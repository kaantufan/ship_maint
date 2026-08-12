import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
    attestGuardedAuditRuntime,
    requireGuardedAuditEnvironment,
} from './guardedAuditRuntime';
import { installGuardedReleaseTurnstile } from './fixtures';

interface AuthMailFixture {
    expectedSha: string;
    runNonce: string;
    companyId: string;
    invited: { userId: string; email: string; token: string };
    recovery: { userId: string; email: string; token: string };
    workspace: {
        email: string;
        primaryCompanyId: string;
        primaryUserId: string;
        alternateCompanyId: string;
        alternateUserId: string;
    };
}

interface ApiResult<T = Record<string, unknown>> {
    status: number;
    body: T;
}

const fixturePath = process.env.E2E_AUTH_MAIL_FIXTURE_PATH ?? '';
const turnstileToken = process.env.E2E_GUARDED_TURNSTILE_TOKEN ?? '';
const currentPassword = process.env.E2E_ADMIN_PASSWORD ?? '';
const invitationPassword = 'NerythInvite9!Alpha';
const changedInvitationPassword = 'NerythChanged9!Alpha';
const resetPassword = 'NerythReset9!Alpha';
let authFixture: AuthMailFixture;
let invitedAccessToken = '';

function readOwnedFixture(): AuthMailFixture {
    if (!path.isAbsolute(fixturePath)) throw new Error('Auth/mail fixture path must be absolute.');
    const repositoryRoot = fs.realpathSync(path.resolve(__dirname, '../..'));
    const parent = path.dirname(fixturePath);
    const parentReal = fs.realpathSync(parent);
    const relative = path.relative(repositoryRoot, parentReal);
    if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..')) {
        throw new Error('Auth/mail fixture must be repository-external.');
    }
    const parentStat = fs.lstatSync(parent);
    const fileStat = fs.lstatSync(fixturePath);
    if (
        !parentStat.isDirectory()
        || parentStat.isSymbolicLink()
        || (parentStat.mode & 0o777) !== 0o700
        || !fileStat.isFile()
        || fileStat.isSymbolicLink()
        || (fileStat.mode & 0o777) !== 0o600
        || (typeof process.getuid === 'function' && (parentStat.uid !== process.getuid() || fileStat.uid !== process.getuid()))
    ) throw new Error('Auth/mail fixture ownership or mode is invalid.');
    const parsed = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as { authMail?: AuthMailFixture };
    const fixture = parsed.authMail;
    if (
        !fixture
        || fixture.expectedSha !== process.env.NERYTH_RELEASE_EXPECTED_SHA
        || fixture.runNonce !== process.env.AUDIT_RUN_NONCE
        || fixture.companyId !== process.env.AUDIT_COMPANY_ID
        || !fixture.invited.token
        || !fixture.recovery.token
    ) throw new Error('Auth/mail fixture identity is invalid.');
    return fixture;
}

async function browserPost<T>(
    page: Page,
    route: string,
    data: Record<string, unknown>,
    accessToken?: string,
): Promise<ApiResult<T>> {
    return page.evaluate(async ({ route, data, accessToken }) => {
        const csrf = document.cookie
            .split('; ')
            .find((entry) => entry.startsWith('csrf-token='))
            ?.slice('csrf-token='.length);
        const response = await fetch(route, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'content-type': 'application/json',
                ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
                ...(csrf ? { 'x-csrf-token': decodeURIComponent(csrf) } : {}),
            },
            body: JSON.stringify(data),
        });
        return { status: response.status, body: await response.json() };
    }, { route, data, accessToken });
}

async function browserPatch<T>(
    page: Page,
    route: string,
    data: Record<string, unknown>,
    accessToken?: string,
): Promise<ApiResult<T>> {
    return page.evaluate(async ({ route, data, accessToken }) => {
        const csrf = document.cookie
            .split('; ')
            .find((entry) => entry.startsWith('csrf-token='))
            ?.slice('csrf-token='.length);
        const response = await fetch(route, {
            method: 'PATCH',
            credentials: 'include',
            headers: {
                'content-type': 'application/json',
                ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
                ...(csrf ? { 'x-csrf-token': decodeURIComponent(csrf) } : {}),
            },
            body: JSON.stringify(data),
        });
        return { status: response.status, body: await response.json() };
    }, { route, data, accessToken });
}

async function browserGet<T>(page: Page, route: string, accessToken: string): Promise<ApiResult<T>> {
    return page.evaluate(async ({ route, accessToken }) => {
        const response = await fetch(route, {
            // This helper probes the explicit bearer. Inheriting a login cookie
            // would exercise the cookie-first browser session instead.
            credentials: 'omit',
            headers: { authorization: `Bearer ${accessToken}` },
        });
        return { status: response.status, body: await response.json() };
    }, { route, accessToken });
}

async function login(page: Page, email: string, password: string) {
    return browserPost<{
        success?: boolean;
        data?: {
            status?: string;
            accessToken?: string;
            user?: { id?: string; companyId?: string };
            workspaceSelectionToken?: string;
            workspaces?: Array<{ opaqueId: string; displayName: string }>;
        };
        error?: { code?: string };
    }>(page, '/api/auth/login', { identifier: email, password, turnstileToken });
}

async function selectWorkspace(page: Page, loginResult: Awaited<ReturnType<typeof login>>, companyName: string) {
    const workspace = loginResult.body.data?.workspaces?.find((candidate) => candidate.displayName === companyName);
    expect(workspace?.opaqueId).toBeTruthy();
    return browserPost<{
        success?: boolean;
        data?: { status?: string; accessToken?: string; user?: { id?: string; companyId?: string } };
        error?: { code?: string };
    }>(page, '/api/auth/select-workspace', {
        workspaceSelectionToken: loginResult.body.data?.workspaceSelectionToken,
        workspaceOpaqueId: workspace!.opaqueId,
    });
}

test.describe('Auth/mail lifecycle staging acceptance', () => {
    test.describe.configure({ mode: 'serial' });
    test.setTimeout(45_000);

    test.beforeAll(() => {
        if (process.env.E2E_ENABLE_AUTH_MAIL !== '1') {
            throw new Error('Auth/mail browser evidence requires the guarded release runner.');
        }
        requireGuardedAuditEnvironment();
        authFixture = readOwnedFixture();
        if (!turnstileToken || !currentPassword) throw new Error('Guarded auth credentials are incomplete.');
    });

    test.beforeEach(async ({ page }) => {
        await attestGuardedAuditRuntime(page);
        await installGuardedReleaseTurnstile(page, 'user-login');
        await page.goto('/login');
    });

    test('register policy and admin invite reach pending → verify → active exactly once', async ({ page }) => {
        const registration = await browserPost(page, '/api/register', {
            companyName: 'Unapproved Browser Registration',
            subdomain: `blocked-${authFixture.runNonce.slice(0, 12)}`,
            name: 'Blocked Owner',
            email: `blocked.${authFixture.runNonce.slice(0, 12)}@neryth.test`,
            password: invitationPassword,
        });
        expect(registration.status).toBe(403);

        const verified = await browserPost<{ success?: boolean; setupToken?: string }>(
            page,
            '/api/auth/verify-email',
            { token: authFixture.invited.token },
        );
        expect(verified.status).toBe(200);
        expect(verified.body.setupToken).toBeTruthy();

        const activated = await browserPost(page, '/api/auth/set-password', {
            setupToken: verified.body.setupToken,
            password: invitationPassword,
        });
        expect(activated.status).toBe(200);
        const replay = await browserPost(page, '/api/auth/verify-email', { token: authFixture.invited.token });
        expect(replay.status).toBe(400);

        const authenticated = await login(page, authFixture.invited.email, invitationPassword);
        expect(authenticated.status).toBe(200);
        expect(authenticated.body.data?.status).toBe('authenticated');
        expect(authenticated.body.data?.user?.companyId).toBe(authFixture.companyId);
        invitedAccessToken = authenticated.body.data?.accessToken ?? '';
        expect(invitedAccessToken).toBeTruthy();
    });

    test('shared-host login and workspace selection issue only the selected tenant session', async ({ page }) => {
        const prepared = await login(page, authFixture.workspace.email, currentPassword);
        expect(prepared.status).toBe(200);
        expect(prepared.body.data?.status).toBe('workspace_selection_required');
        expect(prepared.body.data?.workspaces).toHaveLength(2);
        expect(prepared.body.data?.workspaces?.every((workspace) => !('companyId' in workspace))).toBe(true);

        const selected = await selectWorkspace(page, prepared, 'Codex Workspace Selection Target');
        expect(selected.status).toBe(200);
        expect(selected.body.data?.status).toBe('authenticated');
        expect(selected.body.data?.user).toMatchObject({
            id: authFixture.workspace.alternateUserId,
            companyId: authFixture.workspace.alternateCompanyId,
        });

        const replay = await browserPost(page, '/api/auth/select-workspace', {
            workspaceSelectionToken: prepared.body.data?.workspaceSelectionToken,
            workspaceOpaqueId: prepared.body.data?.workspaces?.[0]?.opaqueId,
        });
        expect(replay.status).toBe(401);
    });

    test('forgot-password stays generic and reset consumes the single current intent', async ({ page }) => {
        const existing = await browserPost(page, '/api/auth/forgot-password', { email: authFixture.recovery.email });
        const missing = await browserPost(page, '/api/auth/forgot-password', {
            email: `missing.${authFixture.runNonce.slice(0, 12)}@neryth.test`,
        });
        expect(existing.status).toBe(200);
        expect(missing.status).toBe(200);
        expect(existing.body).toEqual(missing.body);

        const reset = await browserPost(page, '/api/auth/reset-password', {
            token: authFixture.recovery.token,
            newPassword: resetPassword,
        });
        expect(reset.status).toBe(200);
        const replay = await browserPost(page, '/api/auth/reset-password', {
            token: authFixture.recovery.token,
            newPassword: 'NerythReset9!Replay',
        });
        expect(replay.status).toBe(400);
        const authenticated = await login(page, authFixture.recovery.email, resetPassword);
        expect(authenticated.status).toBe(200);
        expect(authenticated.body.data?.user?.companyId).toBe(authFixture.companyId);
    });

    test('step-up password change revokes the prior authorization epoch', async ({ page }) => {
        expect(invitedAccessToken).toBeTruthy();
        const changed = await browserPost(page, '/api/auth/change-password', {
            currentPassword: invitationPassword,
            newPassword: changedInvitationPassword,
        }, invitedAccessToken);
        expect(changed.status).toBe(200);

        const stale = await browserGet(page, '/api/auth/me', invitedAccessToken);
        expect(stale.status).toBe(401);
        const oldCredential = await login(page, authFixture.invited.email, invitationPassword);
        expect(oldCredential.status).toBe(401);
        const fresh = await login(page, authFixture.invited.email, changedInvitationPassword);
        expect(fresh.status).toBe(200);
        invitedAccessToken = fresh.body.data?.accessToken ?? '';
        expect(invitedAccessToken).toBeTruthy();
    });

    test('deactivation revokes the target session and remains tenant-bound', async ({ page }) => {
        const authenticatedAdmin = await login(page, process.env.E2E_ADMIN_EMAIL ?? '', currentPassword);
        expect(authenticatedAdmin.body.data?.status).toBe('authenticated');
        const adminToken = authenticatedAdmin.body.data?.accessToken ?? '';
        expect(adminToken).toBeTruthy();

        const access = await browserGet<{
            data?: Array<{ id: string; version: string; companyId?: string }>;
        }>(page, '/api/tenant-access', adminToken);
        expect(access.status).toBe(200);
        const target = access.body.data?.find((candidate) => candidate.id === authFixture.invited.userId);
        expect(target?.version).toBeTruthy();
        expect(target?.companyId).not.toBe(authFixture.workspace.alternateCompanyId);

        const current = await browserGet<{ data?: { id?: string } }>(
            page,
            '/api/auth/me',
            invitedAccessToken,
        );
        expect(current.status).toBe(200);
        expect(current.body.data?.id).toBe(authFixture.invited.userId);

        const disabled = await browserPatch(page, `/api/tenant-access/${authFixture.invited.userId}/state`, {
            expectedVersion: target!.version,
            action: 'DEACTIVATE',
        }, adminToken);
        expect(disabled.status).toBe(200);
        const stale = await browserGet(page, '/api/auth/me', invitedAccessToken);
        expect(stale.status).toBe(401);
        const relogin = await login(page, authFixture.invited.email, changedInvitationPassword);
        expect(relogin.status).toBe(401);
    });

    test('disabled provider callbacks fail closed and browser storage contains no fixture bearer', async ({ page }) => {
        const disabled = await browserPost(page, '/api/v1/email-delivery/events', {
            provider: 'guarded-local',
            eventId: `event-${authFixture.runNonce.slice(0, 12)}`,
        });
        expect(disabled.status).toBe(404);
        expect(disabled.body).toMatchObject({ error: { code: 'EMAIL_DELIVERY_WEBHOOK_DISABLED' } });

        const browserStorage = await page.evaluate(() => ({
            local: Object.values(localStorage),
            session: Object.values(sessionStorage),
            cookies: document.cookie,
        }));
        const serialized = JSON.stringify(browserStorage);
        expect(serialized).not.toContain(authFixture.invited.token);
        expect(serialized).not.toContain(authFixture.recovery.token);
    });
});
