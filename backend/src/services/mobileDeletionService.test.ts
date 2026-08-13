import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { type MobileAuthContext } from './mobileAuthService';
import { createMobileDeletionService } from './mobileDeletionService';
import { createMobileTokenService } from './mobileTokenService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const NOW = new Date('2026-08-05T02:00:00.000Z');

function auth(): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access',
        authzFingerprint: 'a'.repeat(64),
        device: { id: DEVICE_ID, sessionId: 'session', userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    };
}

function database() {
    let row: any = null;
    const db: any = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
        mobileDeletionRequest: {
            findFirst: vi.fn().mockImplementation(async () => row),
            create: vi.fn().mockImplementation(async ({ data }: any) => {
                row = { id: '00000000-0000-4000-8000-000000000004', updatedAt: NOW, ...data };
                return row;
            }),
        },
        refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        deviceSession: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        mobileDevice: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        user: {
            findFirst: vi.fn().mockResolvedValue({ updatedAt: new Date(NOW.getTime() - 1_000) }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
    return { db, get row() { return row; } };
}

describe('mobile deletion workflow', () => {
    it('atomically revokes interactive/mobile/push access and records pending pseudonymization audit', async () => {
        const state = database();
        const service = createMobileDeletionService({ tenantDb: () => state.db, now: () => NOW });
        const result = await service.create(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
            reason: 'No longer required',
        }, { ipAddress: '127.0.0.1', requestId: 'request-1' });

        expect(result).toMatchObject({ status: 'PSEUDONYMIZATION_PENDING', pseudonymizationComplete: false, legalAuditReferencesPreserved: true, replayed: false });
        expect(state.db.$transaction).toHaveBeenCalledTimes(1);
        expect(state.db.refreshToken.updateMany).toHaveBeenCalled();
        expect(state.db.deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }));
        expect(state.db.mobileDevice.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: false, refreshTokenHash: null }) }));
        expect(state.db.mobilePushToken.updateMany).toHaveBeenCalled();
        expect(state.db.user.updateMany).toHaveBeenCalled();
        expect(state.db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ mobileDeletionRequestedAt: NOW }),
        }));
        expect(state.db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_ACCOUNT_DELETION_REQUESTED', outcome: 'PSEUDONYMIZATION_PENDING', metadata: { reasonProvided: true, sessionsRevoked: true, replayed: false } }),
        }));
        expect(JSON.stringify(state.db.activityLog.create.mock.calls)).not.toContain('No longer required');
    });

    it('is idempotent and never pretends pseudonymization already completed', async () => {
        const state = database();
        const service = createMobileDeletionService({ tenantDb: () => state.db, now: () => NOW });
        const request = { protocolVersion: 1, schemaVersion: 1, confirmation: 'DELETE_MY_ACCOUNT' };
        await service.create(auth(), request, { ipAddress: 'x' });
        const replay = await service.create(auth(), request, { ipAddress: 'x' });
        expect(replay).toMatchObject({ replayed: true, status: 'PSEUDONYMIZATION_PENDING', pseudonymizationComplete: false });
        expect(state.db.refreshToken.updateMany).toHaveBeenCalledTimes(2);
        expect(await service.current(auth())).toMatchObject({ deletionRequestId: state.row.id, status: 'PSEUDONYMIZATION_PENDING' });
    });

    it('does not disclose another tenant deletion request through the current endpoint', async () => {
        const state = database();
        const foreignDb = { mobileDeletionRequest: { findFirst: vi.fn().mockResolvedValue(null) } };
        const service = createMobileDeletionService({
            tenantDb: (companyId) => companyId === COMPANY_ID ? state.db : foreignDb,
            now: () => NOW,
        });
        await service.create(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
        }, { ipAddress: 'x' });
        const foreign = {
            ...auth(),
            user: { ...auth().user, companyId: '00000000-0000-4000-8000-000000000099' },
        };
        await expect(service.current(foreign)).resolves.toBeNull();
        expect(foreignDb.mobileDeletionRequest.findFirst).toHaveBeenCalledWith({ where: { userId: USER_ID } });
    });

    it('recovers only the bound deletion status with the restricted credential after revocation', async () => {
        const state = database();
        const tokenService = createMobileTokenService('privacy-status-test-secret-at-least-32-characters');
        const service = createMobileDeletionService({ tenantDb: () => state.db, tokenService, now: () => NOW });
        const created = await service.create(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
        }, { ipAddress: 'x' });
        await expect(service.currentWithPrivacyToken(created.privacyStatusToken!))
            .resolves.toMatchObject({ deletionRequestId: state.row.id, status: 'PSEUDONYMIZATION_PENDING' });
        await expect(service.currentWithPrivacyToken(`${created.privacyStatusToken!.slice(0, -1)}x`))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_TOKEN_INVALID' });
        expect(() => tokenService.verifyAccessToken(created.privacyStatusToken!, Math.floor(NOW.getTime() / 1_000))).toThrow();
        expect(() => tokenService.verifyRefreshToken(created.privacyStatusToken!, Math.floor(NOW.getTime() / 1_000))).toThrow();
    });
});
