import type { Request } from '@playwright/test';
import { expect, guardedTenantAccessList, test } from './fixtures';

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
    data?: TenantAccessUser[];
}

function isTenantAccessCreate(request: Request): boolean {
    const pathname = new URL(request.url()).pathname;
    return request.method() === 'POST' && /^\/api(?:\/v1)?\/tenant-access\/?$/.test(pathname);
}

function isTenantAccessList(request: Request): boolean {
    const pathname = new URL(request.url()).pathname;
    return request.method() === 'GET' && /^\/api(?:\/v1)?\/tenant-access\/?$/.test(pathname);
}

test.describe('Provider-disabled personnel invitation acceptance', () => {
    test.use({ serviceWorkers: 'block' });

    test('persists one queued invitation and keeps delivery guidance truthful after refresh', async ({ guardedLoggedInAdmin: loggedInAdmin }) => {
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
        expect(await loggedInAdmin.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);

        await loggedInAdmin.getByRole('button', { name: 'Create user', exact: true }).click();
        await loggedInAdmin.getByLabel('Name', { exact: true }).fill('Audit Invitation Target');
        await loggedInAdmin.getByLabel('Email', { exact: true }).fill(invitationEmail);
        await loggedInAdmin.getByLabel('Account permission', { exact: true }).selectOption('VIEWER');

        const createResponsePromise = loggedInAdmin.waitForResponse((response) => isTenantAccessCreate(response.request()));
        await loggedInAdmin.getByRole('button', { name: 'Create user', exact: true }).last().click();
        const createResponse = await createResponsePromise;
        expect(createResponse.status()).toBe(201);

        const guardedListResponse = await guardedTenantAccessList(loggedInAdmin);
        expect(guardedListResponse.status()).toBe(200);
        const guardedList = await guardedListResponse.json() as TenantAccessEnvelope;
        expect(Array.isArray(guardedList.data)).toBe(true);
        const createdMatches = (guardedList.data ?? []).filter((user) => user.email === invitationEmail);
        expect(createdMatches).toHaveLength(1);
        expect(createdMatches[0].invitation).toMatchObject({
            status: 'QUEUED',
            executionStatus: 'PENDING',
        });
        expect(createdMatches[0].invitation?.outboxId).toBeTruthy();
        const durableOutboxId = createdMatches[0].invitation!.outboxId;

        await expect(loggedInAdmin.getByText(
            'Invitation request queued. Current status: Queued. Inbox placement is not confirmed.',
            { exact: true },
        ).first()).toBeVisible();

        const listResponsePromise = loggedInAdmin.waitForResponse((response) => isTenantAccessList(response.request()));
        await loggedInAdmin.reload();
        const listResponse = await listResponsePromise;
        expect(listResponse.ok()).toBe(true);

        const guardedReloadResponse = await guardedTenantAccessList(loggedInAdmin);
        expect(guardedReloadResponse.status()).toBe(200);
        const guardedReload = await guardedReloadResponse.json() as TenantAccessEnvelope;
        expect(Array.isArray(guardedReload.data)).toBe(true);
        const matchingUsers = (guardedReload.data ?? []).filter((user) => user.email === invitationEmail);
        expect(matchingUsers).toHaveLength(1);
        expect(matchingUsers[0].invitation).toMatchObject({
            outboxId: durableOutboxId,
            status: 'QUEUED',
            executionStatus: 'PENDING',
        });

        const row = loggedInAdmin.getByRole('row').filter({ hasText: invitationEmail });
        await expect(row).toHaveCount(1);
        const delivery = row.getByRole('region', {
            name: 'Invitation delivery Audit Invitation Target',
            exact: true,
        });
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
