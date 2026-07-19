import type { Request } from '@playwright/test';
import { expect, test } from './fixtures';

interface InvitationSummary {
    outboxId: string;
    status: string;
    executionStatus: string;
}

interface TenantAccessUser {
    email: string;
    invitation: InvitationSummary | null;
}

interface TenantAccessEnvelope {
    data?: TenantAccessUser | TenantAccessUser[];
}

function isTenantAccessCreate(request: Request): boolean {
    const pathname = new URL(request.url()).pathname;
    return request.method() === 'POST' && /^\/api(?:\/v1)?\/tenant-access\/?$/.test(pathname);
}

function isTenantAccessList(request: Request): boolean {
    const pathname = new URL(request.url()).pathname;
    return request.method() === 'GET' && /^\/api(?:\/v1)?\/tenant-access\/?$/.test(pathname);
}

function assertDisposableInvitationEnvironment(): void {
    const baseUrl = new URL(process.env.E2E_BASE_URL ?? 'http://localhost:5173');
    const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1']);
    if (!loopbackHosts.has(baseUrl.hostname)) {
        throw new Error('Personnel invitation acceptance requires a disposable loopback runtime.');
    }
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('Personnel invitation acceptance requires NODE_ENV=development.');
    }
    if (process.env.ALLOW_AUDIT_FIXTURE !== 'NERYTH_DISPOSABLE_AUDIT') {
        throw new Error('Personnel invitation acceptance requires the guarded disposable audit fixture.');
    }
    if (!process.env.AUDIT_COMPANY_ID?.startsWith('codex-audit-')) {
        throw new Error('Personnel invitation acceptance requires an owned codex-audit tenant.');
    }
    if (!/^[a-z0-9-]+$/.test(process.env.AUDIT_EMAIL_SUFFIX ?? '')) {
        throw new Error('Personnel invitation acceptance requires the fixture-owned email suffix.');
    }
    const expectedAdminEmail = `audit.admin.${process.env.AUDIT_EMAIL_SUFFIX}@neryth.test`;
    if (process.env.E2E_ADMIN_EMAIL !== expectedAdminEmail) {
        throw new Error('Personnel invitation acceptance requires the fixture-owned admin account.');
    }
    if (process.env.SENDGRID_INVITATION_SMTP_ENABLED === 'true'
        || process.env.SENDGRID_EVENT_WEBHOOK_ENABLED === 'true') {
        throw new Error('Personnel invitation acceptance must run with the invitation provider disabled.');
    }
}

test.describe('Provider-disabled personnel invitation acceptance', () => {
    test.beforeAll(() => assertDisposableInvitationEnvironment());

    test('persists one queued invitation and keeps delivery guidance truthful after refresh', async ({ loggedInAdmin }) => {
        const invitationEmail = `audit.invitee.${process.env.AUDIT_EMAIL_SUFFIX}@neryth.test`;
        const createRequests: string[] = [];
        loggedInAdmin.on('request', (request) => {
            if (isTenantAccessCreate(request)) createRequests.push(request.url());
        });

        await loggedInAdmin.goto('/access-management');
        await expect(loggedInAdmin.getByRole('heading', { level: 1, name: 'Access Management' })).toBeVisible();
        await expect(loggedInAdmin.getByText(
            /If no message arrives, ask the recipient to check Spam or Junk and allowlist the sender\./,
        ).first()).toBeVisible();

        await loggedInAdmin.getByRole('button', { name: 'Create user', exact: true }).click();
        await loggedInAdmin.getByLabel('Name', { exact: true }).fill('Audit Invitation Target');
        await loggedInAdmin.getByLabel('Email', { exact: true }).fill(invitationEmail);
        await loggedInAdmin.getByLabel('Access role', { exact: true }).selectOption('VIEWER');

        const createResponsePromise = loggedInAdmin.waitForResponse((response) => isTenantAccessCreate(response.request()));
        await loggedInAdmin.getByRole('button', { name: 'Create user', exact: true }).last().click();
        const createResponse = await createResponsePromise;
        expect(createResponse.status(), await createResponse.text()).toBe(201);

        const created = await createResponse.json() as TenantAccessEnvelope;
        expect(Array.isArray(created.data)).toBe(false);
        const createdUser = created.data as TenantAccessUser;
        expect(createdUser.email).toBe(invitationEmail);
        expect(createdUser.invitation).toMatchObject({
            status: 'QUEUED',
            executionStatus: 'PENDING',
        });
        expect(createdUser.invitation?.outboxId).toBeTruthy();
        const durableOutboxId = createdUser.invitation!.outboxId;

        await expect(loggedInAdmin.getByText(
            'Invitation request queued. Current status: Queued. Inbox placement is not confirmed.',
            { exact: true },
        ).first()).toBeVisible();

        const listResponsePromise = loggedInAdmin.waitForResponse((response) => isTenantAccessList(response.request()));
        await loggedInAdmin.reload();
        const listResponse = await listResponsePromise;
        expect(listResponse.ok(), await listResponse.text()).toBe(true);

        const listed = await listResponse.json() as TenantAccessEnvelope;
        expect(Array.isArray(listed.data)).toBe(true);
        const matchingUsers = (listed.data as TenantAccessUser[]).filter((user) => user.email === invitationEmail);
        expect(matchingUsers).toHaveLength(1);
        expect(matchingUsers[0].invitation).toMatchObject({
            outboxId: durableOutboxId,
            status: 'QUEUED',
            executionStatus: 'PENDING',
        });

        const row = loggedInAdmin.getByRole('row').filter({ hasText: invitationEmail });
        await expect(row).toHaveCount(1);
        const delivery = row.getByRole('region', { name: 'Invitation delivery', exact: true });
        await expect(delivery).toBeVisible();
        await expect(delivery.getByText('Queued', { exact: true })).toBeVisible();
        await expect(delivery).toContainText('The invitation is queued for processing.');
        await expect(delivery).not.toContainText(/delivered|Inbox/i);

        await expect(loggedInAdmin.getByText(
            /If no message arrives, ask the recipient to check Spam or Junk and allowlist the sender\./,
        ).first()).toBeVisible();
        await expect(loggedInAdmin.getByText(/Resending does not guarantee inbox delivery\./).first()).toBeVisible();
        expect(createRequests).toHaveLength(1);
    });
});
