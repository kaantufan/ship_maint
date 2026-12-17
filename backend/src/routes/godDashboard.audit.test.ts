import express from 'express';
import http from 'http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const db = {
        refreshToken: { findMany: vi.fn(), updateMany: vi.fn() },
        user: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
        adminAuditLog: { create: vi.fn() },
        godAuditLog: { create: vi.fn() },
        activityLog: { findMany: vi.fn(), count: vi.fn() },
        $transaction: vi.fn(),
    };
    return {
        db,
        logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    };
});

vi.mock('../config/database', () => ({ prisma: mocks.db }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import godRouter from './godDashboard';

const USER_ID = '6c1f0b8e-2a3d-4c5e-8f9a-0b1c2d3e4f5a';
let server: http.Server | undefined;

async function start(stepUpAt: Date = new Date()): Promise<string> {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.adminUser = { id: 'admin-1', email: 'admin@example.com', role: 'PLATFORM_ADMIN' } as typeof req.adminUser;
        req.adminSessionId = 'session-1';
        req.adminAuthLevel = 'PASSWORD_TOTP' as typeof req.adminAuthLevel;
        req.adminStepUpAt = stepUpAt;
        next();
    });
    app.use('/god', godRouter);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/god`;
}

describe('god dashboard audit trail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.db.refreshToken.findMany.mockResolvedValue([{ id: 'rt-1' }]);
        mocks.db.godAuditLog.create.mockResolvedValue({ id: 'audit-1' });
    });

    afterEach(async () => {
        if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = undefined;
    });

    it('Y-6: the operator activity log lists failed sign-ins, marked by their outcome', async () => {
        mocks.db.activityLog.findMany.mockResolvedValue([
            { id: 'log-1', action: 'LOGIN', entityType: 'User', entityId: USER_ID, description: 'USER_LOGIN', metadata: {}, outcome: 'FAILURE', createdAt: new Date(), user: null, company: null },
        ]);
        mocks.db.activityLog.count.mockResolvedValue(1);
        const base = await start();

        const res = await fetch(`${base}/activity-logs?action=LOGIN`);
        const body = await res.json() as { data: Array<{ outcome: string }> };

        expect(res.status).toBe(200);
        expect(body.data[0].outcome).toBe('FAILURE');
        const where = mocks.db.activityLog.findMany.mock.calls[0][0].where;
        expect(where).toEqual({ action: 'LOGIN' });
        expect(JSON.stringify(where)).not.toContain('FAILURE');
    });

    it('writes the view audit row before the response is sent', async () => {
        const order: string[] = [];
        mocks.db.godAuditLog.create.mockImplementation(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            order.push('audit');
            return { id: 'audit-1' };
        });
        const base = await start();

        const res = await fetch(`${base}/sessions`);
        order.push('response');

        expect(res.status).toBe(200);
        expect(order).toEqual(['audit', 'response']);
        expect(mocks.db.godAuditLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ adminUserId: 'admin-1', action: 'VIEW_SESSIONS' }),
        });
    });

    it('keeps read semantics but logs a visible error when the view audit write fails', async () => {
        mocks.db.godAuditLog.create.mockRejectedValueOnce(new Error('audit store down'));
        const base = await start();

        const res = await fetch(`${base}/sessions`);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: [{ id: 'rt-1' }] });
        expect(mocks.logger.error).toHaveBeenCalledWith('God audit log write failed', expect.objectContaining({
            action: 'VIEW_SESSIONS',
            adminUserId: 'admin-1',
            error: 'audit store down',
        }));
    });

    it('writes the UPDATE_USER audit row inside the update transaction', async () => {
        const tx = {
            user: { update: vi.fn().mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', role: 'VIEWER', status: 'active', isActive: true, companyId: 'c-1', company: { id: 'c-1', name: 'Acme' }, rank: null }) },
            godAuditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-2' }) },
        };
        mocks.db.user.findUnique.mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', role: 'TECHNICIAN', isActive: true, companyId: 'c-1' });
        mocks.db.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
        const base = await start();

        const res = await fetch(`${base}/users/${USER_ID}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'VIEWER' }),
        });

        expect(res.status).toBe(200);
        expect(tx.godAuditLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ action: 'UPDATE_USER', targetCompanyId: 'c-1', adminUserId: 'admin-1' }),
        });
        expect(mocks.db.godAuditLog.create).not.toHaveBeenCalled();
        expect(mocks.db.user.update).not.toHaveBeenCalled();
    });

    it('fails the user update (rolled back) when its audit row cannot be written', async () => {
        mocks.db.user.findUnique.mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', role: 'TECHNICIAN', isActive: true, companyId: 'c-1' });
        mocks.db.$transaction.mockRejectedValueOnce(new Error('audit insert failed'));
        const base = await start();

        const res = await fetch(`${base}/users/${USER_ID}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'VIEWER' }),
        });

        expect(res.status).toBe(500);
        expect(mocks.logger.info).not.toHaveBeenCalledWith('God updated user', expect.anything());
    });

    it('writes the DEACTIVATE_USER audit row in the same transaction as the deactivation', async () => {
        mocks.db.user.findUnique.mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', isActive: true, companyId: 'c-1' });
        mocks.db.user.update.mockReturnValue('user-update-op');
        mocks.db.refreshToken.updateMany.mockReturnValue('revoke-op');
        mocks.db.godAuditLog.create.mockReturnValue('audit-op');
        mocks.db.$transaction.mockResolvedValue([{ id: USER_ID, name: 'Ada', email: 'ada@example.com', isActive: false, companyId: 'c-1' }, { count: 2 }, { id: 'audit-3' }]);
        const base = await start();

        const res = await fetch(`${base}/users/${USER_ID}/deactivate`, { method: 'PUT' });

        expect(res.status).toBe(200);
        expect(mocks.db.$transaction).toHaveBeenCalledWith(['user-update-op', 'revoke-op', 'audit-op']);
        expect(mocks.db.godAuditLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                action: 'DEACTIVATE_USER',
                description: 'Deactivated user Ada (ada@example.com)',
                targetCompanyId: 'c-1',
            }),
        });
    });

    it('fails the deactivation when the transaction including the audit row fails', async () => {
        mocks.db.user.findUnique.mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', isActive: true, companyId: 'c-1' });
        mocks.db.$transaction.mockRejectedValueOnce(new Error('audit insert failed'));
        const base = await start();

        const res = await fetch(`${base}/users/${USER_ID}/deactivate`, { method: 'PUT' });

        expect(res.status).toBe(500);
    });

    it('requires a fresh step-up for god user mutations', async () => {
        mocks.db.adminAuditLog.create.mockResolvedValue({ id: 'denial-1' });
        const base = await start(new Date(Date.now() - 60 * 60_000));
        const res = await fetch(`${base}/users/${USER_ID}/deactivate`, { method: 'PUT' });
        expect(res.status).toBe(403);
        expect(mocks.db.user.findUnique).not.toHaveBeenCalled();
    });

    it('refuses to deactivate or demote the last active tenant administrator', async () => {
        mocks.db.user.findUnique.mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', role: 'ADMIN', status: 'APPROVED', isActive: true, companyId: 'c-1' });
        mocks.db.user.count.mockResolvedValue(1);
        const base = await start();
        const deactivate = await fetch(`${base}/users/${USER_ID}/deactivate`, { method: 'PUT' });
        expect(deactivate.status).toBe(409);
        const demote = await fetch(`${base}/users/${USER_ID}`, {
            method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'VIEWER' }),
        });
        expect(demote.status).toBe(409);
        expect(mocks.db.$transaction).not.toHaveBeenCalled();
    });

    it('refuses to promote a tenant user to the unmanageable tenant SUPER_ADMIN role', async () => {
        const base = await start();
        const res = await fetch(`${base}/users/${USER_ID}`, {
            method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'SUPER_ADMIN' }),
        });
        expect(res.status).toBe(400);
        expect(mocks.db.user.findUnique).not.toHaveBeenCalled();
        expect(mocks.db.$transaction).not.toHaveBeenCalled();
    });

    it('does not count a pending ADMIN as the last active administrator', async () => {
        mocks.db.user.findUnique.mockResolvedValue({ id: USER_ID, name: 'Ada', email: 'ada@example.com', role: 'ADMIN', status: 'PENDING', isActive: true, companyId: 'c-1' });
        mocks.db.user.count.mockResolvedValue(1);
        mocks.db.user.update.mockReturnValue('user-update-op');
        mocks.db.refreshToken.updateMany.mockReturnValue('revoke-op');
        mocks.db.godAuditLog.create.mockReturnValue('audit-op');
        mocks.db.$transaction.mockResolvedValue([{ id: USER_ID, name: 'Ada', email: 'ada@example.com', isActive: false, companyId: 'c-1' }, { count: 0 }, { id: 'audit-4' }]);
        const base = await start();
        const res = await fetch(`${base}/users/${USER_ID}/deactivate`, { method: 'PUT' });
        expect(res.status).toBe(200);
        expect(mocks.db.user.count).not.toHaveBeenCalled();
    });
});
