import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminTrustedDeviceDatabase, AdminTrustedDeviceRecord } from './adminTrustedDeviceService';

const NOW = new Date('2026-08-25T06:30:00.000Z');

function database() {
    const rows = new Map<string, AdminTrustedDeviceRecord>();
    const db: AdminTrustedDeviceDatabase = {
        adminTrustedDevice: {
            create: vi.fn(async ({ data }: Parameters<AdminTrustedDeviceDatabase['adminTrustedDevice']['create']>[0]) => {
                const row: AdminTrustedDeviceRecord = { id: `device-${rows.size + 1}`, revokeReason: null, revokedAt: null, createdAt: NOW, updatedAt: NOW, ...data };
                rows.set(row.id, row);
                return structuredClone(row);
            }),
            findUnique: vi.fn(async ({ where }: Parameters<AdminTrustedDeviceDatabase['adminTrustedDevice']['findUnique']>[0]) => {
                return structuredClone([...rows.values()].find((row) => row.tokenHash === where.tokenHash) ?? null);
            }),
            updateMany: vi.fn(async ({ where, data }: Parameters<AdminTrustedDeviceDatabase['adminTrustedDevice']['updateMany']>[0]) => {
                const row = rows.get(where.id);
                if (!row
                    || row.adminUserId !== where.adminUserId
                    || row.tokenHash !== where.tokenHash
                    || row.securityVersionAtIssue !== where.securityVersionAtIssue
                    || row.revokedAt !== where.revokedAt
                    || row.expiresAt <= where.expiresAt.gt) return { count: 0 };
                Object.assign(row, data, { updatedAt: NOW });
                return { count: 1 };
            }),
            findMany: vi.fn(async (args: unknown) => {
                if (!args || typeof args !== 'object' || !('where' in args)
                    || !args.where || typeof args.where !== 'object' || !('adminUserId' in args.where)) return [];
                const { adminUserId } = args.where;
                return [...rows.values()].filter((row) => row.adminUserId === adminUserId);
            }),
        },
    };
    return { db, rows };
}

describe('adminTrustedDeviceService', () => {
    beforeEach(() => vi.useRealTimers());

    it('stores only a token hash and sets an absolute seven-day expiry', async () => {
        const {
            ADMIN_TRUSTED_DEVICE_MAX_AGE_MS,
            issueAdminTrustedDevice,
        } = await import('./adminTrustedDeviceService');
        const { db, rows } = database();
        const issued = await issueAdminTrustedDevice(db, {
            adminUserId: 'admin-1',
            securityVersion: 3,
            userAgent: 'Chrome on macOS',
            now: NOW,
        });

        expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const stored = [...rows.values()][0];
        expect(stored.tokenHash).not.toBe(issued.token);
        expect(JSON.stringify(stored)).not.toContain(issued.token);
        expect(stored.expiresAt.getTime()).toBe(NOW.getTime() + ADMIN_TRUSTED_DEVICE_MAX_AGE_MS);
    });

    it('rotates a valid token without extending expiry and rejects replay/security-version drift', async () => {
        const { consumeAdminTrustedDevice, issueAdminTrustedDevice } = await import('./adminTrustedDeviceService');
        const { db, rows } = database();
        const issued = await issueAdminTrustedDevice(db, {
            adminUserId: 'admin-1', securityVersion: 3, userAgent: 'Chrome', now: NOW,
        });
        const expiresAt = [...rows.values()][0].expiresAt;
        const usedAt = new Date(NOW.getTime() + 60_000);

        const consumed = await consumeAdminTrustedDevice(db, {
            token: issued.token,
            adminUserId: 'admin-1',
            securityVersion: 3,
            userAgent: 'Chrome',
            now: usedAt,
        });
        expect(consumed.accepted).toBe(true);
        if (!consumed.accepted) throw new Error('Expected trusted-device acceptance');
        expect(consumed.token).not.toBe(issued.token);
        expect(consumed.device.expiresAt).toEqual(expiresAt);

        await expect(consumeAdminTrustedDevice(db, {
            token: issued.token, adminUserId: 'admin-1', securityVersion: 3, now: usedAt,
        })).resolves.toEqual({ accepted: false, reason: 'invalid_or_replayed' });
        await expect(consumeAdminTrustedDevice(db, {
            token: consumed.token, adminUserId: 'admin-1', securityVersion: 4, now: usedAt,
        })).resolves.toEqual({ accepted: false, reason: 'security_version_mismatch' });
    });

    it('fails closed for expired or malformed bearer tokens', async () => {
        const { consumeAdminTrustedDevice, issueAdminTrustedDevice } = await import('./adminTrustedDeviceService');
        const { db } = database();
        const issued = await issueAdminTrustedDevice(db, {
            adminUserId: 'admin-1', securityVersion: 3, now: NOW,
        });

        await expect(consumeAdminTrustedDevice(db, {
            token: issued.token,
            adminUserId: 'admin-1',
            securityVersion: 3,
            now: new Date(NOW.getTime() + 8 * 24 * 60 * 60_000),
        })).resolves.toEqual({ accepted: false, reason: 'expired' });
        await expect(consumeAdminTrustedDevice(db, {
            token: 'not-a-token', adminUserId: 'admin-1', securityVersion: 3, now: NOW,
        })).resolves.toEqual({ accepted: false, reason: 'invalid_or_replayed' });
    });

    it('binds the remembered token to the browser that enrolled it', async () => {
        const { consumeAdminTrustedDevice, issueAdminTrustedDevice } = await import('./adminTrustedDeviceService');
        const { db } = database();
        const issued = await issueAdminTrustedDevice(db, {
            adminUserId: 'admin-1',
            securityVersion: 3,
            userAgent: 'Neryth Browser A',
            now: NOW,
        });

        await expect(consumeAdminTrustedDevice(db, {
            token: issued.token,
            adminUserId: 'admin-1',
            securityVersion: 3,
            userAgent: 'Neryth Browser B',
            now: new Date(NOW.getTime() + 1_000),
        })).resolves.toEqual({ accepted: false, reason: 'user_agent_mismatch' });
    });
});
