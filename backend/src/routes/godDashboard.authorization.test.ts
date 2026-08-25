import express from 'express';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
    role: undefined as string | undefined,
    db: {
        errorTrackingLog: {
            count: vi.fn().mockResolvedValue(0),
            groupBy: vi.fn().mockResolvedValue([]),
        },
        refreshToken: { count: vi.fn().mockResolvedValue(0) },
        adminUser: { findFirst: vi.fn().mockResolvedValue({ totpEnabled: true, totpSecret: 'enc:v1:test' }) },
        adminWebAuthnCredential: { count: vi.fn().mockResolvedValue(1) },
        adminRecoveryCode: { count: vi.fn().mockResolvedValue(16) },
        godAuditLog: {
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
        },
        company: { findMany: vi.fn().mockResolvedValue([]) },
    },
    authenticateAdmin: vi.fn((req: any, _res: unknown, next: () => void) => {
        if (auth.role) {
            req.adminUser = {
                id: 'admin-1',
                email: 'admin@example.com',
                role: auth.role,
            };
            req.adminAuthLevel = 'PASSWORD_TOTP';
        }
        next();
    }),
    requireNonRecoveryAdminSession: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));

vi.mock('../config/database', () => ({
    prisma: auth.db,
}));

vi.mock('../config/logger', () => ({
    default: {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
    },
}));

vi.mock('../middleware', async (importOriginal) => ({
    ...await importOriginal<typeof import('../middleware')>(),
    authenticateAdmin: auth.authenticateAdmin,
    requireNonRecoveryAdminSession: auth.requireNonRecoveryAdminSession,
}));

import apiRouter from './index';

async function requestGodDashboard(role?: string) {
    auth.role = role;
    const app = express();
    app.use('/api', apiRouter);

    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });

    try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/admin/god/dashboard`);
        return {
            status: response.status,
            body: await response.json() as any,
        };
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }
}

describe('god dashboard mounted authorization boundary', () => {
    beforeEach(() => {
        auth.role = undefined;
        vi.clearAllMocks();
    });

    it.each(['SUPER_ADMIN', 'PLATFORM_SUPPORT']) (
        'rejects a non-PLATFORM_ADMIN %s before any dashboard handler runs',
        async (role) => {
            const response = await requestGodDashboard(role);

            expect(response).toEqual({
                status: 403,
                body: {
                    error: {
                        code: 'FORBIDDEN',
                        message: 'God mode requires PLATFORM_ADMIN role',
                    },
                },
            });
            expect(auth.authenticateAdmin).toHaveBeenCalled();
            expect(auth.requireNonRecoveryAdminSession).toHaveBeenCalled();
        },
    );

    it('rejects a request without an admin principal', async () => {
        const response = await requestGodDashboard();

        expect(response.status).toBe(401);
        expect(response.body.error).toEqual({
            code: 'ADMIN_AUTH_REQUIRED',
            message: 'Admin authentication is required.',
        });
        expect(auth.authenticateAdmin).toHaveBeenCalled();
        expect(auth.requireNonRecoveryAdminSession).toHaveBeenCalled();
    });

    it('allows PLATFORM_ADMIN through the real mount chain', async () => {
        const response = await requestGodDashboard('PLATFORM_ADMIN');

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            success: true,
            data: {
                totalErrors24h: 0,
                criticalErrors24h: 0,
                errorsByType: [],
                errorsByCompany: [],
                activeSessionCount: 0,
                recentGodActivity: [],
            },
        });
        expect(auth.authenticateAdmin).toHaveBeenCalled();
        expect(auth.requireNonRecoveryAdminSession).toHaveBeenCalled();
    });
});
