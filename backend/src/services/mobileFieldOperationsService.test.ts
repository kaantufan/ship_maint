import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import type { TenantPrismaClient } from '../config/tenantPrisma';
import type { MobileAuthContext } from './mobileAuthService';
import { createMobileFieldOperationsService } from './mobileFieldOperationsService';
import type { MobileAuthorizedFacility } from './mobileFieldAccessService';
import { type CapabilityMap, emptyCapabilityMap } from './capabilityService';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const REQUEST_ID = '44444444-4444-4444-8444-444444444444';

function mobileAuth(role: UserRole): MobileAuthContext {
    return {
        claims: {} as MobileAuthContext['claims'],
        accessToken: 'test-access-token',
        authzFingerprint: 'test-authz-version',
        device: { id: 'device-id', sessionId: 'session-id', userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.test', name: 'Crew', role, rank: null },
    };
}

const capabilities: CapabilityMap = {
    ...emptyCapabilityMap(),
    'work-orders.write': true,
};

const facility: MobileAuthorizedFacility = {
    id: FACILITY_ID,
    name: 'Engine room',
    sector: 'MARITIME',
    slaEnabled: false,
    capabilities,
};

function serviceFixture() {
    const mobileSyncOperationFindFirst = vi.fn();
    const mobileSyncOperationUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = {
        part: { findFirst: vi.fn() },
        workOrder: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({
                id: REQUEST_ID,
                facilityId: FACILITY_ID,
                createdById: USER_ID,
                title: 'Hydraulic leak',
                description: 'Leak below pump housing',
                priority: 'HIGH',
                partId: null,
                partNameSnapshot: null,
                status: 'DRAFT',
                version: 1,
                createdAt: new Date('2026-08-12T10:00:00.000Z'),
                updatedAt: new Date('2026-08-12T10:00:00.000Z'),
            }),
        },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id' }) },
        mobileSyncOperation: {
            findFirst: mobileSyncOperationFindFirst,
            updateMany: mobileSyncOperationUpdateMany,
        },
        mobileSyncBatch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        activityLog: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'audit-id' }),
        },
        $transaction: vi.fn(async (work: (transaction: TenantPrismaClient) => Promise<unknown>) => work(db)),
    } as unknown as TenantPrismaClient;
    return {
        db,
        mocks: { mobileSyncOperationFindFirst, mobileSyncOperationUpdateMany },
        service: createMobileFieldOperationsService({
            tenantDb: () => db,
            resolveFacility: (async () => facility) as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
        }),
    };
}

describe('mobile field request boundary', () => {
    it('denies viewer writes before any domain query', async () => {
        const { db, service } = serviceFixture();

        await expect(service.createRequest(mobileAuth(UserRole.VIEWER), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: REQUEST_ID,
            facilityId: FACILITY_ID,
            title: 'Hydraulic leak',
            description: 'Leak below pump housing',
            priority: 'HIGH',
            assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_MUTATION_FORBIDDEN' });

        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('creates a request with server-owned tenant and actor fields', async () => {
        const { db, service } = serviceFixture();

        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: REQUEST_ID,
            facilityId: FACILITY_ID,
            title: 'Hydraulic leak',
            description: 'Leak below pump housing',
            priority: 'HIGH',
            assetId: null,
        })).resolves.toMatchObject({ id: REQUEST_ID, status: 'DRAFT' });

        expect(db.workOrder.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                id: REQUEST_ID,
                facilityId: FACILITY_ID,
                companyId: COMPANY_ID,
                createdById: USER_ID,
            }),
        }));
    });

    it('requeues only the caller-owned retryable operation with a state-and-version CAS', async () => {
        const { service, mocks } = serviceFixture();
        const operationId = '55555555-5555-4555-8555-555555555555';
        mocks.mobileSyncOperationFindFirst.mockResolvedValue({
            id: 'operation-row-id',
            opId: operationId,
            batchId: '66666666-6666-4666-8666-666666666666',
            facilityId: FACILITY_ID,
            userId: USER_ID,
            deviceId: 'device-id',
            operationType: 'WORK_ORDER_START',
            entityId: REQUEST_ID,
            status: 'RETRYABLE',
            baseVersion: '3',
            payload: { expectedVersion: 3 },
            payloadHash: 'a'.repeat(64),
            availableAt: new Date('2026-08-12T10:00:00.000Z'),
            errorCode: 'MOBILE_TRANSIENT_FAILURE',
        });

        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            operationId,
            action: 'RETRY',
            expectedState: 'RETRYABLE',
            expectedBaseVersion: '3',
            idempotencyKey: 'recovery-command-0001',
        })).resolves.toMatchObject({ operationId, action: 'RETRY', outcome: 'REQUEUED', state: 'ACCEPTED' });

        expect(mocks.mobileSyncOperationUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                opId: operationId,
                facilityId: FACILITY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                status: 'RETRYABLE',
                baseVersion: '3',
            }),
        }));
    });

    it('fails closed when a defer request reaches an ineligible stored operation state', async () => {
        const { service, mocks } = serviceFixture();
        const operationId = '55555555-5555-4555-8555-555555555555';
        mocks.mobileSyncOperationFindFirst.mockResolvedValue({
            id: 'operation-row-id',
            opId: operationId,
            batchId: '66666666-6666-4666-8666-666666666666',
            facilityId: FACILITY_ID,
            userId: USER_ID,
            deviceId: 'device-id',
            operationType: 'WORK_ORDER_START',
            entityId: REQUEST_ID,
            status: 'PROCESSING',
            baseVersion: '3',
            payload: { expectedVersion: 3 },
            payloadHash: 'a'.repeat(64),
            availableAt: new Date('2026-08-12T10:00:00.000Z'),
            errorCode: null,
        });

        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            operationId,
            action: 'DEFER',
            expectedState: 'RETRYABLE',
            expectedBaseVersion: '3',
            deferUntil: '2026-08-12T11:00:00.000Z',
            idempotencyKey: 'recovery-command-0002',
        })).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_RECOVERY_STALE' });
    });
});
