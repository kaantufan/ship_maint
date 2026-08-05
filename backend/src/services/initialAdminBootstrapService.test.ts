import { AdminRole, Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { bootstrapInitialPlatformAdmin } from './initialAdminBootstrapService';

function databaseDouble(options?: { admins?: Array<{ id: string; email: string }>; companies?: number }) {
    const admins = options?.admins ?? [];
    const tx = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        company: { count: vi.fn().mockResolvedValue(options?.companies ?? 0) },
        adminUser: {
            findMany: vi.fn().mockResolvedValue(admins),
            create: vi.fn().mockResolvedValue({ id: 'admin-1', email: 'owner@neryth.com' }),
        },
        adminAuditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const db = {
        $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    return { db, tx };
}

describe('bootstrapInitialPlatformAdmin', () => {
    const input = {
        email: 'Owner@Neryth.com',
        name: 'Initial Owner',
        password: 'This-is-a-long-bootstrap-password-42!',
    };

    it('creates exactly one SUPER_ADMIN and records a secret-free audit entry', async () => {
        const { db, tx } = databaseDouble();
        const hashPassword = vi.fn().mockResolvedValue('password-hash');

        const result = await bootstrapInitialPlatformAdmin(input, db as never, hashPassword);

        expect(result).toEqual({ created: true, adminId: 'admin-1', email: 'owner@neryth.com' });
        expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
        expect(tx.$executeRaw).toHaveBeenCalledOnce();
        expect(tx.$executeRaw).toHaveBeenCalledBefore(tx.company.count);
        expect(tx.$executeRaw).toHaveBeenCalledBefore(tx.adminUser.findMany);
        expect(tx.adminUser.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            email: 'owner@neryth.com',
            name: 'Initial Owner',
            passwordHash: 'password-hash',
            role: AdminRole.SUPER_ADMIN,
            isActive: true,
        }) });
        expect(JSON.stringify(tx.adminAuditLog.create.mock.calls)).not.toContain(input.password);
        expect(JSON.stringify(tx.adminAuditLog.create.mock.calls)).not.toContain('password-hash');
    });

    it('is idempotent only for the same normalized initial admin', async () => {
        const { db, tx } = databaseDouble({ admins: [{ id: 'admin-1', email: 'owner@neryth.com' }] });
        const result = await bootstrapInitialPlatformAdmin(input, db as never, vi.fn());
        expect(result).toEqual({ created: false, adminId: 'admin-1', email: 'owner@neryth.com' });
        expect(tx.adminUser.create).not.toHaveBeenCalled();
    });

    it('refuses a second admin and a non-empty tenant control plane', async () => {
        const second = databaseDouble({ admins: [{ id: 'admin-1', email: 'other@neryth.com' }] });
        await expect(bootstrapInitialPlatformAdmin(input, second.db as never, vi.fn())).rejects.toThrow('INITIAL_ADMIN_ALREADY_EXISTS');

        const tenantExists = databaseDouble({ companies: 1 });
        await expect(bootstrapInitialPlatformAdmin(input, tenantExists.db as never, vi.fn())).rejects.toThrow('CONTROL_PLANE_NOT_EMPTY');
    });

    it('rejects weak or malformed credentials before opening a transaction', async () => {
        const { db } = databaseDouble();
        await expect(bootstrapInitialPlatformAdmin({ ...input, email: 'bad' }, db as never, vi.fn())).rejects.toThrow('INVALID_ADMIN_EMAIL');
        await expect(bootstrapInitialPlatformAdmin({ ...input, password: 'short' }, db as never, vi.fn())).rejects.toThrow('INVALID_ADMIN_PASSWORD');
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('rejects passwords beyond the bcrypt 72-byte boundary before hashing', async () => {
        const { db } = databaseDouble();
        const hashPassword = vi.fn();
        const sharedPrefix = 'a'.repeat(72);

        await expect(bootstrapInitialPlatformAdmin({
            ...input,
            password: `${sharedPrefix}A1!`,
        }, db as never, hashPassword)).rejects.toThrow('INVALID_ADMIN_PASSWORD');
        await expect(bootstrapInitialPlatformAdmin({
            ...input,
            password: `${sharedPrefix}Z9?`,
        }, db as never, hashPassword)).rejects.toThrow('INVALID_ADMIN_PASSWORD');
        expect(hashPassword).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
    });
});
