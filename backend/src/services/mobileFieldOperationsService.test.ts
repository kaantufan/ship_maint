import { Department, Prisma, UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TenantPrismaClient } from '../config/tenantPrisma';
import { MobileWorkOrderDetailResponseSchema } from '@neryth/shared/mobile';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { createMobileFieldOperationsService } from './mobileFieldOperationsService';
import type { MobileAuthorizedFacility } from './mobileFieldAccessService';
import { type CapabilityMap, emptyCapabilityMap } from './capabilityService';
import { computeCanonicalPayloadHash } from './mobileSyncProtocol';
import { notifyMobileRecordChanged } from './mobileDeliveryNotifier';
import { buildUserAuthorizationVersion, type UserAuthorizationState } from '../utils/userAuthorizationVersion';
import {
    assertMobileDomainMutationAllowed,
    readMobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';

vi.mock('./mobileDeliveryNotifier', () => ({ notifyMobileRecordChanged: vi.fn() }));

vi.mock('./mobileAccountAuthorityService', async (importOriginal) => ({
    ...await importOriginal<typeof import('./mobileAccountAuthorityService')>(),
    assertMobileDomainMutationAllowed: vi.fn(),
    readMobileAccountAuthority: vi.fn(),
}));

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const REQUEST_ID = '44444444-4444-4444-8444-444444444444';
const MAINTENANCE_RECORD_ID = '55555555-5555-4555-8555-555555555555';
const DATABASE_NOW = new Date('2026-08-12T10:00:00.000Z');

function queryText(query: unknown): string {
    return query && typeof query === 'object' && 'strings' in query
        ? String((query as { strings?: readonly string[] }).strings?.join(' '))
        : String(query);
}

function livePrincipal(
    role: UserRole = UserRole.TECHNICIAN,
    overrides: Partial<MobileAccountAuthorityPrincipal> = {},
): MobileAccountAuthorityPrincipal {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'crew@example.test',
        passwordHash: 'hashed-password',
        name: 'Current crew',
        role,
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-08-12T09:59:00.000Z'),
        rank: null,
        company: {} as MobileAccountAuthorityPrincipal['company'],
        ...overrides,
    };
}

function fullAuthority(
    databaseNow = DATABASE_NOW,
    principal: MobileAccountAuthorityPrincipal | null = livePrincipal(),
) {
    return {
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'a'.repeat(64),
        databaseNow,
        graphStatus: principal ? 'SCOPED' : 'MISSING',
        principal,
    } as const;
}

beforeEach(() => {
    vi.mocked(notifyMobileRecordChanged).mockClear();
    vi.mocked(assertMobileDomainMutationAllowed).mockReset().mockResolvedValue(fullAuthority());
    vi.mocked(readMobileAccountAuthority).mockReset().mockResolvedValue(fullAuthority());
});

function mobileAuth(role: UserRole): MobileAuthContext {
    return {
        claims: {} as MobileAuthContext['claims'],
        accessToken: 'test-access-token',
        authzFingerprint: 'test-authz-version',
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'a'.repeat(64),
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

function pendingReviewWorkOrder(overrides: Record<string, unknown> = {}) {
    return {
        id: REQUEST_ID,
        workOrderNumber: 'WO-REVIEW-1',
        title: 'Review completed pump work',
        description: null,
        type: 'CORRECTIVE',
        priority: 'HIGH',
        status: 'COMPLETED',
        version: 7,
        dueDate: null,
        updatedAt: DATABASE_NOW,
        waitReasonCode: null,
        waitReasonNote: null,
        waitingSince: null,
        assignedToId: 'crew-1',
        assignedToNameSnapshot: 'Crew',
        laborCost: 0,
        partsSubtotal: 0,
        otherCost: 0,
        totalCost: 0,
        facility: { id: FACILITY_ID, name: 'Engine room' },
        part: null,
        checklist: [],
        comments: [],
        maintenanceRecord: { id: MAINTENANCE_RECORD_ID, status: 'PENDING', reviewComment: null },
        ...overrides,
    };
}

function serviceFixture() {
    const mobileSyncOperationFindFirst = vi.fn();
    const mobileSyncOperationUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const mobileSyncRecoveryReceiptFindFirst = vi.fn().mockResolvedValue(null);
    const mobileSyncRecoveryReceiptCreate = vi.fn().mockImplementation(async ({ data }) => ({ id: 'recovery-receipt-id', ...data }));
    const mobileWorkOrderReviewReceiptFindFirst = vi.fn().mockResolvedValue(null);
    const mobileWorkOrderReviewReceiptCreate = vi.fn().mockImplementation(async ({ data }) => ({ id: 'review-receipt-id', ...data }));
    const reviewMaintenanceRecordMock = vi.fn().mockImplementation(async (
        _db,
        recordId: string,
        input: { status: 'APPROVED' | 'REJECTED' },
    ) => ({
        id: recordId,
        status: input.status,
        approvedAt: DATABASE_NOW,
        performedById: 'crew-1',
        part: { system: { facilityId: FACILITY_ID } },
    }));
    const queryRawMock = vi.fn().mockImplementation(async (query: unknown) => {
        const sql = queryText(query);
        if (sql.includes('FROM "facilities"')) {
            return [{ id: FACILITY_ID, sector: 'MARITIME', slaEnabled: false }];
        }
        if (sql.includes('FROM "facility_assignments"')) return [{ id: 'assignment-id' }];
        if (sql.includes('FROM "mobile_sync_operations"')) return [{ id: 'operation-row-id' }];
        return [{ id: 'device-id' }];
    });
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
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id' }) },
        mobileSyncOperation: {
            findFirst: mobileSyncOperationFindFirst,
            updateMany: mobileSyncOperationUpdateMany,
            count: vi.fn().mockResolvedValue(0),
        },
        mobileSyncRecoveryReceipt: {
            findFirst: mobileSyncRecoveryReceiptFindFirst,
            create: mobileSyncRecoveryReceiptCreate,
        },
        mobileWorkOrderReviewReceipt: {
            findFirst: mobileWorkOrderReviewReceiptFindFirst,
            create: mobileWorkOrderReviewReceiptCreate,
        },
        mobileSyncBatch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        activityLog: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'audit-id' }),
        },
        $queryRaw: queryRawMock,
        $transaction: vi.fn(),
    } as unknown as TenantPrismaClient;
    const transactionDb = { ...db, $transaction: undefined } as unknown as TenantPrismaClient;
    vi.mocked(db.$transaction).mockImplementation(async (work) => work(transactionDb as never) as never);
    const tenantDb = vi.fn(() => db);
    const resolveFacilityMock = vi.fn(async (
        _db: TenantPrismaClient,
        _auth: MobileAuthContext,
        _facilityId: string,
    ) => facility);
    return {
        db,
        mocks: {
            queryRawMock,
            mobileSyncOperationFindFirst,
            mobileSyncOperationUpdateMany,
            mobileSyncRecoveryReceiptFindFirst,
            mobileSyncRecoveryReceiptCreate,
            mobileWorkOrderReviewReceiptFindFirst,
            mobileWorkOrderReviewReceiptCreate,
            reviewMaintenanceRecordMock,
            tenantDb,
            resolveFacilityMock,
            transactionDb,
        },
        service: createMobileFieldOperationsService({
            tenantDb,
            resolveFacility: resolveFacilityMock as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
            reviewMaintenanceRecord: reviewMaintenanceRecordMock as never,
        }),
    };
}

describe('mobile field request boundary', () => {
    it('rejects every drain-only field mutation before tenant or facility resolution', async () => {
        const { service, mocks } = serviceFixture();

        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 1,
        } as never)).rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        await expect(service.commandWorkOrder(mobileAuth(UserRole.TECHNICIAN), REQUEST_ID, {
            protocolVersion: 1,
        } as never)).rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 1,
        } as never)).rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        expect(mocks.tenantDb).not.toHaveBeenCalled();
    });

    it('denies viewer writes before any domain query', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            fullAuthority(DATABASE_NOW, livePrincipal(UserRole.VIEWER)),
        );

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

        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(1);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('denies a route-authorized admin after the locked principal is downgraded to viewer', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            fullAuthority(DATABASE_NOW, livePrincipal(UserRole.VIEWER)),
        );

        await expect(service.createRequest(mobileAuth(UserRole.ADMIN), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: REQUEST_ID,
            facilityId: FACILITY_ID,
            title: 'Hydraulic leak',
            description: 'Leak below pump housing',
            priority: 'HIGH',
            assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_MUTATION_FORBIDDEN' });

        expect(db.mobileDevice.findFirst).toHaveBeenCalledTimes(1);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('uses the locked technician principal for facility resolution and entity scope instead of stale admin claims', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            fullAuthority(DATABASE_NOW, livePrincipal(UserRole.TECHNICIAN)),
        );
        mocks.resolveFacilityMock.mockResolvedValueOnce({
            ...facility,
            capabilities: { ...facility.capabilities, 'work-orders.read': true },
        });

        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            command: 'DEFER',
            expectedVersion: 3,
            reasonCode: 'WAIT_PART',
            note: 'Seal ordered',
        } as never)).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_WORK_ORDER_NOT_FOUND' });

        expect(mocks.resolveFacilityMock).toHaveBeenCalledWith(
            mocks.transactionDb,
            expect.objectContaining({
                authzFingerprint: expect.stringMatching(/^v2:[a-f0-9]{64}$/),
                user: expect.objectContaining({
                    id: USER_ID,
                    companyId: COMPANY_ID,
                    name: 'Current crew',
                    role: UserRole.TECHNICIAN,
                }),
            }),
            FACILITY_ID,
        );
        expect(db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: REQUEST_ID,
                facilityId: FACILITY_ID,
                assignedToId: USER_ID,
            }),
        }));
    });

    it('re-evaluates the locked rank before facility capability resolution', async () => {
        const { db, service, mocks } = serviceFixture();
        const staleAuth = mobileAuth(UserRole.ADMIN);
        staleAuth.user.rank = {
            id: 'stale-rank', name: 'Stale chief', level: 100, maxManageableLevel: 100,
            canManagePersonnel: true, permissions: ['*'], canApprove: true,
            canAssignPermissions: true, canCreateRanks: true,
            updatedAt: new Date('2026-08-12T09:00:00.000Z'), department: Department.MANAGEMENT,
        };
        const currentRank = {
            id: 'current-rank', name: 'Current rank', level: 10, maxManageableLevel: null,
            canManagePersonnel: false, permissions: [] as string[], canApprove: false,
            canAssignPermissions: false, canCreateRanks: false,
            updatedAt: new Date('2026-08-12T09:59:00.000Z'), department: Department.TECHNICAL,
        };
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            fullAuthority(DATABASE_NOW, livePrincipal(UserRole.TECHNICIAN, {
                rankId: currentRank.id,
                rank: currentRank,
            })),
        );
        mocks.resolveFacilityMock.mockImplementationOnce(async (_db, currentAuth) => {
            expect(currentAuth.user.rank).toMatchObject({
                id: currentRank.id,
                canManagePersonnel: false,
                canApprove: false,
            });
            throw new MobileApiError(403, 'MOBILE_CAPABILITY_FORBIDDEN', 'Live rank no longer permits this facility write');
        });

        await expect(service.commandWorkOrder(staleAuth, REQUEST_ID, {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            command: 'DEFER',
            expectedVersion: 3,
            reasonCode: 'WAIT_PART',
            note: 'Seal ordered',
        } as never)).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_CAPABILITY_FORBIDDEN' });

        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
    });

    it.each([
        ['request', (service: ReturnType<typeof createMobileFieldOperationsService>, auth: MobileAuthContext) => service.createRequest(auth, {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        })],
        ['command', (service: ReturnType<typeof createMobileFieldOperationsService>, auth: MobileAuthContext) => service.commandWorkOrder(auth, REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'DEFER', expectedVersion: 3, reasonCode: 'WAIT_PART', note: 'Seal ordered',
        } as never)],
        ['recovery', (service: ReturnType<typeof createMobileFieldOperationsService>, auth: MobileAuthContext) => service.recoverSyncOperation(auth, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            operationId: '55555555-5555-4555-8555-555555555555', action: 'RETRY',
            expectedState: 'RETRYABLE', expectedBaseVersion: '3', idempotencyKey: 'revoked-device-0001',
        })],
    ] as const)('denies a revoked or replaced device session before %s domain access', async (_name, invoke) => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(db.mobileDevice.findFirst).mockResolvedValueOnce(null);

        await expect(invoke(service, mobileAuth(UserRole.TECHNICIAN)))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });

        expect(db.mobileDevice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'device-id',
                companyId: COMPANY_ID,
                userId: USER_ID,
                sessionId: 'session-id',
                isActive: true,
                revokedAt: null,
            }),
        }));
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(mocks.mobileSyncOperationFindFirst).not.toHaveBeenCalled();
        expect(db.activityLog.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('denies a device revoked between the live read and row lock before facility access', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(db.$queryRaw).mockResolvedValueOnce([]);

        await expect(service.createRequest(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        })).rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });

        expect(db.mobileDevice.findFirst).toHaveBeenCalledTimes(1);
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it.each([
        ['missing', null],
        ['malformed', { ...livePrincipal(), role: 'ROOT' } as unknown as MobileAccountAuthorityPrincipal],
    ])('denies a %s locked principal before device, facility or entity access', async (_name, principal) => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(DATABASE_NOW, principal));

        await expect(service.createRequest(mobileAuth(UserRole.ADMIN), {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' });

        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('revalidates live account authority first inside the request transaction and denies replay in read-only mode', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(db.workOrder.findFirst).mockResolvedValue({ id: REQUEST_ID } as never);
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'),
        );

        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: REQUEST_ID,
            facilityId: FACILITY_ID,
            title: 'Hydraulic leak',
            description: 'Leak below pump housing',
            priority: 'HIGH',
            assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });

        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledWith(mocks.transactionDb, {
            companyId: COMPANY_ID,
            principalId: USER_ID,
        });
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('rechecks authority before reading a P2002 replay after the account flips to read only', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed)
            .mockResolvedValueOnce(fullAuthority())
            .mockRejectedValueOnce(new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'));
        vi.mocked(db.workOrder.create).mockRejectedValueOnce({ code: 'P2002' });

        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });

        expect(db.$transaction).toHaveBeenCalledTimes(2);
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(2);
        expect(mocks.resolveFacilityMock).toHaveBeenCalledTimes(1);
        expect(db.workOrder.findFirst).toHaveBeenCalledTimes(1);
    });

    it('checks account authority before facility and request delegates for full access', async () => {
        const order: string[] = [];
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockImplementationOnce(async () => {
            order.push('authority');
            return fullAuthority(DATABASE_NOW, livePrincipal(UserRole.REQUESTER));
        });
        vi.mocked(db.mobileDevice.findFirst).mockImplementationOnce((async () => {
            order.push('device');
            return { id: 'device-id' } as never;
        }) as never);
        vi.mocked(db.$queryRaw).mockImplementationOnce((async () => {
            order.push('device-lock');
            return [{ id: 'device-id' }];
        }) as never);
        mocks.resolveFacilityMock.mockImplementationOnce(async () => {
            order.push('facility');
            return facility;
        });
        vi.mocked(db.workOrder.findFirst).mockImplementationOnce((async () => {
            order.push('request');
            return null;
        }) as never);

        await service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        });

        expect(order).toEqual(['authority', 'device', 'device-lock', 'facility', 'request']);
    });

    it('preserves facility denial after account authority and before entity access', async () => {
        const { db, service, mocks } = serviceFixture();
        mocks.resolveFacilityMock.mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_FACILITY_FORBIDDEN', 'Facility access is forbidden'),
        );

        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_FACILITY_FORBIDDEN' });

        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(1);
        expect(mocks.resolveFacilityMock).toHaveBeenCalledTimes(1);
        expect(db.part.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('denies command writes on a live state flip even when route context says full', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted'),
        );

        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'DEFER', expectedVersion: 3, reasonCode: 'WAIT_PART', note: 'Seal ordered',
        } as never)).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' });

        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
    });

    it.each(['RETRY', 'DEFER', 'CORRECT', 'OMIT'] as const)(
        'denies %s recovery before every operation, receipt, batch and audit delegate in read-only mode',
        async (action) => {
            const { db, service, mocks } = serviceFixture();
            vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
                new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'),
            );

            await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
                protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
                operationId: '55555555-5555-4555-8555-555555555555', action,
                expectedState: action === 'RETRY' || action === 'DEFER' ? 'RETRYABLE' : 'CONFLICT',
                expectedBaseVersion: '3', deferUntil: '2026-08-12T11:00:00.000Z',
                idempotencyKey: `read-only-${action.toLowerCase()}-0001`,
            } as never)).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });

            expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
            expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
            expect(mocks.mobileSyncOperationFindFirst).not.toHaveBeenCalled();
            expect(mocks.mobileSyncOperationUpdateMany).not.toHaveBeenCalled();
            expect(db.mobileSyncBatch.updateMany).not.toHaveBeenCalled();
            expect(db.activityLog.findFirst).not.toHaveBeenCalled();
            expect(db.activityLog.create).not.toHaveBeenCalled();
        },
    );

    it('bubbles account authority infrastructure failures without mapping them to policy', async () => {
        const outage = new Error('authority database unavailable');
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(outage);

        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        })).rejects.toBe(outage);

        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('reruns authority first on a serializable recovery retry and still denies every domain delegate', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed)
            .mockRejectedValueOnce({ code: 'P2034' })
            .mockRejectedValueOnce(new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'));

        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            operationId: '55555555-5555-4555-8555-555555555555', action: 'RETRY',
            expectedState: 'RETRYABLE', expectedBaseVersion: '3', idempotencyKey: 'retry-authority-0001',
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });

        expect(db.$transaction).toHaveBeenCalledTimes(2);
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(2);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncOperationFindFirst).not.toHaveBeenCalled();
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

    it('notifies facility reviewers only when a request is newly created, never on replay or a unique-key race', async () => {
        const input = {
            protocolVersion: 2, schemaVersion: 1, requestId: REQUEST_ID, facilityId: FACILITY_ID,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH' as const, assetId: null,
        };
        const { db, service } = serviceFixture();
        vi.mocked(db.workOrder.create).mockImplementationOnce((async () => {
            expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
            return {
                id: REQUEST_ID, facilityId: FACILITY_ID, createdById: USER_ID, title: input.title,
                description: input.description, priority: 'HIGH', partId: null, partNameSnapshot: null,
                status: 'DRAFT', version: 1, createdAt: DATABASE_NOW, updatedAt: DATABASE_NOW,
            };
        }) as never);
        await service.createRequest(mobileAuth(UserRole.REQUESTER), input);
        expect(notifyMobileRecordChanged).toHaveBeenCalledTimes(1);
        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: COMPANY_ID,
            facilityId: FACILITY_ID,
            workOrderId: REQUEST_ID,
            userIds: [],
            includeFacilityReviewers: true,
            actorId: USER_ID,
        });

        vi.mocked(notifyMobileRecordChanged).mockClear();
        const stored = {
            id: REQUEST_ID, facilityId: FACILITY_ID, createdById: USER_ID, title: input.title,
            description: input.description, priority: input.priority, partId: null, partNameSnapshot: null,
            status: 'DRAFT', version: 1, createdAt: DATABASE_NOW, updatedAt: DATABASE_NOW,
        };
        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce(stored as never);
        await service.createRequest(mobileAuth(UserRole.REQUESTER), input);
        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce(null).mockResolvedValueOnce(stored as never);
        vi.mocked(db.workOrder.create).mockRejectedValueOnce({ code: 'P2002' });
        await service.createRequest(mobileAuth(UserRole.REQUESTER), input);
        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
    });

    it('notifies assignee and creator after a committed mobile DEFER and nobody on a version conflict', async () => {
        // The locked principal is the assigned technician; pausing is execution (assignee only).
        const row = pendingReviewWorkOrder({ status: 'OPEN', version: 3, createdById: 'requester-1', assignedToId: USER_ID });
        const command = {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'DEFER', expectedVersion: 3, reasonCode: 'WAIT_PART', note: 'Seal ordered',
        } as never;
        const { db, service, mocks } = serviceFixture();
        mocks.resolveFacilityMock.mockResolvedValue({
            ...facility,
            capabilities: { ...facility.capabilities, 'work-orders.read': true },
        });
        vi.mocked(db.workOrder.findFirst).mockResolvedValue(row as never);
        vi.mocked(db.$transaction).mockImplementation((async (work: (tx: unknown) => Promise<unknown>) => {
            const result = await work(db);
            expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
            return result;
        }) as never);
        await service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command);
        expect(notifyMobileRecordChanged).toHaveBeenCalledTimes(1);
        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: COMPANY_ID,
            facilityId: FACILITY_ID,
            workOrderId: REQUEST_ID,
            userIds: [USER_ID, 'requester-1'],
            actorId: USER_ID,
        });

        vi.mocked(notifyMobileRecordChanged).mockClear();
        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce({ ...row, assignedToId: 'crew-1' } as never);
        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_WORK_EXECUTION_FORBIDDEN' });
        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();

        vi.mocked(db.workOrder.updateMany).mockResolvedValueOnce({ count: 0 });
        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ code: 'MOBILE_VERSION_CONFLICT' });
        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
    });

    it('replays an identical request, rejects mismatches and recovers a matching unique-key race', async () => {
        const input = {
            protocolVersion: 2,
            schemaVersion: 1,
            requestId: REQUEST_ID,
            facilityId: FACILITY_ID,
            title: 'Hydraulic leak',
            description: 'Leak below pump housing',
            priority: 'HIGH' as const,
            assetId: '77777777-7777-4777-8777-777777777777',
        };
        const stored = {
            id: REQUEST_ID,
            facilityId: FACILITY_ID,
            createdById: USER_ID,
            title: input.title,
            description: input.description,
            priority: input.priority,
            partId: input.assetId,
            partNameSnapshot: 'Pump',
            status: 'DRAFT',
            version: 1,
            createdAt: new Date('2026-08-12T10:00:00Z'),
            updatedAt: new Date('2026-08-12T10:00:00Z'),
        };
        const { db, service } = serviceFixture();
        vi.mocked(db.part.findFirst).mockResolvedValue({ id: input.assetId, name: 'Pump' } as never);
        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce(stored as never);
        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), input)).resolves.toMatchObject({ id: REQUEST_ID, assetName: 'Pump' });

        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce({ ...stored, title: 'Different' } as never);
        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), input)).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });

        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce(null).mockResolvedValueOnce(stored as never);
        vi.mocked(db.workOrder.create).mockRejectedValueOnce({ code: 'P2002' });
        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), input)).resolves.toMatchObject({ id: REQUEST_ID });

        vi.mocked(db.part.findFirst).mockResolvedValueOnce(null);
        await expect(service.createRequest(mobileAuth(UserRole.REQUESTER), { ...input, requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }))
            .rejects.toMatchObject({ code: 'MOBILE_ASSET_NOT_FOUND' });
    });

    it.each([
        ['REJECTED', 'OMIT', 'OMITTED'],
        ['CONFLICT', 'CORRECT', 'CORRECTION_REQUIRED'],
    ] as const)(
        'records %s %s recovery append-only without mutating the terminal original',
        async (expectedState, action, outcome) => {
            const { service, mocks } = serviceFixture();
            const operationId = '55555555-5555-4555-8555-555555555555';
            mocks.mobileSyncOperationFindFirst.mockResolvedValue({
                id: 'operation-row-id', opId: operationId, batchId: 'batch-id', facilityId: FACILITY_ID,
                userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: REQUEST_ID,
                status: expectedState, baseVersion: '3', payload: { expectedVersion: 3 }, payloadHash: 'a'.repeat(64),
                availableAt: DATABASE_NOW, errorCode: 'MOBILE_VERSION_CONFLICT',
            });

            await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
                protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, operationId,
                action, expectedState, expectedBaseVersion: '3',
                idempotencyKey: `append-only-${action.toLowerCase()}-0001`,
            })).resolves.toMatchObject({ operationId, action, outcome, state: expectedState });

            expect(mocks.mobileSyncOperationUpdateMany).not.toHaveBeenCalled();
            expect(mocks.mobileSyncRecoveryReceiptCreate).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    originalOperationId: 'operation-row-id',
                    requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                    responseHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                    action,
                    outcome,
                }),
            }));
            const lockSql = vi.mocked(mocks.transactionDb.$queryRaw).mock.calls
                .map(([query]) => queryText(query));
            expect(lockSql.find((sql) => sql.includes('FROM "facilities"'))).toMatch(/"companyId"[\s\S]*FOR UPDATE/);
            expect(lockSql.find((sql) => sql.includes('FROM "facility_assignments"')))
                .toMatch(/"companyId"[\s\S]*"userId"[\s\S]*"facilityId"[\s\S]*FOR UPDATE/);
        },
    );

    it('fails closed before recovery reads when the resolved facility is no longer active at the lock boundary', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(db.$queryRaw)
            .mockResolvedValueOnce([{ id: 'device-id' }])
            .mockResolvedValueOnce([]);

        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            operationId: '55555555-5555-4555-8555-555555555555',
            action: 'OMIT',
            expectedState: 'REJECTED',
            expectedBaseVersion: '3',
            idempotencyKey: 'facility-lock-race-0001',
        })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });

        expect(mocks.mobileSyncOperationFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptCreate).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('fails closed before recovery reads when the live facility assignment is revoked at the lock boundary', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(db.$queryRaw)
            .mockResolvedValueOnce([{ id: 'device-id' }])
            .mockResolvedValueOnce([{ id: FACILITY_ID, sector: 'MARITIME', slaEnabled: false }])
            .mockResolvedValueOnce([]);

        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: FACILITY_ID,
            operationId: '55555555-5555-4555-8555-555555555555',
            action: 'OMIT',
            expectedState: 'REJECTED',
            expectedBaseVersion: '3',
            idempotencyKey: 'assignment-lock-race-0001',
        })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });

        expect(mocks.mobileSyncOperationFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptCreate).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('prevents a different recovery command after an immutable omit resolution', async () => {
        const { service, db, mocks } = serviceFixture();
        const operationId = '55555555-5555-4555-8555-555555555555';
        mocks.mobileSyncOperationFindFirst.mockResolvedValue({
            id: 'operation-row-id', opId: operationId, batchId: 'batch-id', facilityId: FACILITY_ID,
            userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: REQUEST_ID,
            status: 'REJECTED', baseVersion: '3', payload: { expectedVersion: 3 }, payloadHash: 'a'.repeat(64),
            availableAt: DATABASE_NOW, errorCode: 'MOBILE_VERSION_CONFLICT',
        });
        mocks.mobileSyncRecoveryReceiptFindFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'omit-resolution-id' });

        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, operationId,
            action: 'CORRECT', expectedState: 'REJECTED', expectedBaseVersion: '3',
            idempotencyKey: 'post-omit-correction-0001',
        })).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_RECOVERY_ALREADY_RESOLVED' });
        expect(mocks.mobileSyncOperationUpdateMany).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptCreate).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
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
        })).resolves.toMatchObject({ operationId, action: 'RETRY', outcome: 'REQUEUED', state: 'RETRYABLE' });

        expect(mocks.mobileSyncOperationUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                opId: operationId,
                facilityId: FACILITY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
                status: 'RETRYABLE',
                baseVersion: '3',
            }),
            data: { availableAt: DATABASE_NOW },
        }));
        expect(mocks.mobileSyncRecoveryReceiptCreate).toHaveBeenCalledTimes(1);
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

    it('defers retryable operations inside seven days and terminally omits rejected operations', async () => {
        const { service, mocks } = serviceFixture();
        const operationId = '55555555-5555-4555-8555-555555555555';
        const stored = {
            id: 'operation-row-id', opId: operationId, batchId: 'batch-id', facilityId: FACILITY_ID,
            userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: REQUEST_ID,
            status: 'RETRYABLE', baseVersion: '3', payload: { expectedVersion: 3 }, payloadHash: 'a'.repeat(64),
            availableAt: new Date('2026-08-12T10:00:00Z'), errorCode: 'MOBILE_TRANSIENT_FAILURE',
        };
        mocks.mobileSyncOperationFindFirst.mockResolvedValueOnce(stored);
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, operationId,
            action: 'DEFER', expectedState: 'RETRYABLE', expectedBaseVersion: '3',
            deferUntil: new Date(DATABASE_NOW.getTime() + 60_000).toISOString(), idempotencyKey: 'defer-operation-1',
        })).resolves.toMatchObject({
            action: 'DEFER', outcome: 'DEFERRED', state: 'RETRYABLE',
            availableAt: '2026-08-12T10:01:00.000Z',
            processedAt: DATABASE_NOW.toISOString(),
        });
        expect(mocks.mobileSyncOperationUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { availableAt: expect.any(Date) },
        }));

        mocks.mobileSyncOperationFindFirst.mockResolvedValueOnce({ ...stored, status: 'REJECTED', errorCode: 'MOBILE_COMMAND_REJECTED' });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, operationId,
            action: 'OMIT', expectedState: 'REJECTED', expectedBaseVersion: '3', idempotencyKey: 'omit-operation-1',
        })).resolves.toMatchObject({ action: 'OMIT', outcome: 'OMITTED', state: 'REJECTED', terminal: true });
        expect(mocks.mobileSyncOperationUpdateMany).toHaveBeenCalledTimes(1);
        expect(mocks.mobileSyncRecoveryReceiptCreate).toHaveBeenCalledTimes(2);
    });

    it('replays a validated recovery receipt without mutating the durable operation again', async () => {
        const { service, mocks } = serviceFixture();
        const operationId = '55555555-5555-4555-8555-555555555555';
        const command = {
            protocolVersion: 2 as const,
            schemaVersion: 1 as const,
            facilityId: FACILITY_ID,
            operationId,
            action: 'RETRY' as const,
            expectedState: 'RETRYABLE' as const,
            expectedBaseVersion: '3',
            idempotencyKey: 'receipt-replay-0001',
        };
        mocks.mobileSyncOperationFindFirst.mockResolvedValue({
            id: 'operation-row-id', opId: operationId, batchId: 'batch-id', facilityId: FACILITY_ID,
            userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: REQUEST_ID,
            status: 'RETRYABLE', baseVersion: '3', payload: { expectedVersion: 3 }, payloadHash: 'a'.repeat(64),
            availableAt: new Date('2026-08-12T10:00:00Z'), errorCode: 'MOBILE_TRANSIENT_FAILURE',
        });
        const response = {
            operationId,
            action: 'RETRY' as const,
            outcome: 'REQUEUED' as const,
            state: 'RETRYABLE' as const,
            baseVersion: '3',
            availableAt: '2026-08-12T10:00:00.000Z',
            processedAt: '2026-08-12T10:00:00.000Z',
            terminal: false,
            replayed: false,
        };
        mocks.mobileSyncRecoveryReceiptFindFirst.mockResolvedValue({
            requestHash: computeCanonicalPayloadHash(command as never),
            responseHash: computeCanonicalPayloadHash(response as never),
            response,
        });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), command)).resolves.toEqual({
            ...response,
            replayed: true,
        });
        expect(mocks.mobileSyncOperationUpdateMany).not.toHaveBeenCalled();
    });

    it('rejects mismatched recovery receipts, invalid deferrals and a lost operation CAS', async () => {
        const operationId = '55555555-5555-4555-8555-555555555555';
        const command = {
            protocolVersion: 2 as const, schemaVersion: 1 as const, facilityId: FACILITY_ID, operationId,
            action: 'RETRY' as const, expectedState: 'RETRYABLE' as const, expectedBaseVersion: '3',
            idempotencyKey: 'recovery-negative-0001',
        };
        const { service, mocks } = serviceFixture();
        const stored = {
            id: 'operation-row-id', opId: operationId, batchId: 'batch-id', facilityId: FACILITY_ID,
            userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: REQUEST_ID,
            status: 'RETRYABLE', baseVersion: '3', payload: { expectedVersion: 3 }, payloadHash: 'a'.repeat(64),
            availableAt: new Date('2026-08-12T10:00:00Z'), errorCode: 'MOBILE_TRANSIENT_FAILURE',
        };
        mocks.mobileSyncOperationFindFirst.mockResolvedValue(stored);
        mocks.mobileSyncRecoveryReceiptFindFirst.mockResolvedValueOnce({
            requestHash: 'different', responseHash: 'a'.repeat(64), response: {},
        });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), command))
            .rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });

        mocks.mobileSyncRecoveryReceiptFindFirst.mockResolvedValue(null);
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            ...command,
            action: 'DEFER',
            deferUntil: new Date(Date.now() + 8 * 24 * 60 * 60_000).toISOString(),
            idempotencyKey: 'recovery-negative-0002',
        })).rejects.toMatchObject({ code: 'MOBILE_RECOVERY_DEFER_INVALID' });

        mocks.mobileSyncOperationUpdateMany.mockResolvedValueOnce({ count: 0 });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
            ...command, idempotencyKey: 'recovery-negative-0003',
        })).rejects.toMatchObject({ code: 'MOBILE_RECOVERY_STALE' });
    });

    it('rejects role-ineligible recovery, invalid actions and malformed receipts', async () => {
        const operationId = '55555555-5555-4555-8555-555555555555';
        const command = {
            protocolVersion: 2 as const, schemaVersion: 1 as const, facilityId: FACILITY_ID, operationId,
            action: 'CORRECT' as const, expectedState: 'QUARANTINED' as const, expectedBaseVersion: '3',
            idempotencyKey: 'recovery-denial-0001',
        };
        const { service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed)
            .mockResolvedValueOnce(fullAuthority(DATABASE_NOW, livePrincipal(UserRole.REQUESTER)))
            .mockResolvedValueOnce(fullAuthority(DATABASE_NOW, livePrincipal(UserRole.TECHNICIAN)))
            .mockResolvedValueOnce(fullAuthority(DATABASE_NOW, livePrincipal(UserRole.TECHNICIAN)));
        const stored = {
            id: 'operation-row-id', opId: operationId, batchId: 'batch-id', facilityId: FACILITY_ID,
            userId: USER_ID, deviceId: 'device-id', operationType: 'WORK_ORDER_START', entityId: REQUEST_ID,
            status: 'QUARANTINED', baseVersion: '3', payload: { expectedVersion: 3 }, payloadHash: 'a'.repeat(64),
            availableAt: new Date(), errorCode: null,
        };
        mocks.mobileSyncOperationFindFirst.mockResolvedValue(stored);
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.REQUESTER), command))
            .rejects.toMatchObject({ code: 'MOBILE_RECOVERY_FORBIDDEN' });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), command))
            .rejects.toMatchObject({ code: 'MOBILE_RECOVERY_ACTION_FORBIDDEN' });
        mocks.mobileSyncRecoveryReceiptFindFirst.mockResolvedValueOnce({
            requestHash: computeCanonicalPayloadHash(command as never),
            responseHash: 'a'.repeat(64),
            response: {},
        });
        await expect(service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), command))
            .rejects.toMatchObject({ code: 'MOBILE_RECOVERY_RECEIPT_INVALID' });
    });

    it.each([
        ['APPROVE', 'APPROVED'],
        ['REQUEST_CORRECTION', 'REJECTED'],
    ] as const)('atomically commits an idempotent supervisor %s review', async (reviewCommand, reviewStatus) => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.MANAGER),
        ));
        vi.mocked(db.workOrder.findFirst).mockResolvedValue(pendingReviewWorkOrder() as never);
        const command = reviewCommand === 'APPROVE'
            ? {
                protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
                command: reviewCommand, expectedVersion: 7,
                idempotencyKey: 'review-command-approve',
            } as const
            : {
                protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
                command: reviewCommand, expectedVersion: 7,
                idempotencyKey: 'review-command-correction', reviewComment: 'Evidence is incomplete.',
            } as const;

        await expect(service.commandWorkOrder(mobileAuth(UserRole.MANAGER), REQUEST_ID, command))
            .resolves.toEqual({
                review: {
                    workOrderId: REQUEST_ID,
                    recordId: MAINTENANCE_RECORD_ID,
                    command: reviewCommand,
                    status: reviewStatus,
                    expectedVersion: 7,
                    reviewedAt: DATABASE_NOW.toISOString(),
                },
                replayed: false,
            });
        const advisoryQuery = vi.mocked(db.$queryRaw).mock.calls.find(([query]) => (
            queryText(query).includes('pg_advisory_xact_lock')
        ))?.[0] as { text: string; values: unknown[] } | undefined;
        // Prisma binds JS numbers as bigint; PostgreSQL's two-key overload requires int4.
        expect(advisoryQuery?.text).toMatch(
            /pg_advisory_xact_lock\(\$1::integer, \$2::integer\)::text/,
        );
        const scopedHash = Buffer.from(computeCanonicalPayloadHash({
            companyId: COMPANY_ID,
            userId: USER_ID,
            deviceId: 'device-id',
            idempotencyKey: command.idempotencyKey,
        }), 'hex');
        expect(advisoryQuery?.values).toEqual([
            scopedHash.readInt32BE(0), scopedHash.readInt32BE(4),
        ]);
        // The web review's order (user, facility, assignment) even without a subscription lock.
        const lockSteps = vi.mocked(db.$queryRaw).mock.calls.map(([query]) => {
            const sql = queryText(query);
            return sql.includes('pg_advisory_xact_lock') ? 'advisory' : sql.match(/FROM "(\w+)"/)?.[1];
        });
        expect(lockSteps).toEqual(['mobile_devices', 'users', 'facilities', 'facility_assignments', 'advisory']);
        expect(queryText(vi.mocked(db.$queryRaw).mock.calls[1]![0])).toMatch(/FOR UPDATE\s*$/);
        expect(mocks.reviewMaintenanceRecordMock).toHaveBeenCalledWith(
            mocks.transactionDb,
            MAINTENANCE_RECORD_ID,
            expect.objectContaining({ status: reviewStatus }),
            expect.objectContaining({ role: UserRole.MANAGER }),
            {
                authorizationPolicy: 'WORK_ORDER_RBAC',
                workOrderPrecondition: {
                    workOrderId: REQUEST_ID,
                    expectedVersion: 7,
                    expectedAssignedToId: 'crew-1',
                    expectedStatus: 'COMPLETED',
                },
            },
        );
        expect(mocks.mobileWorkOrderReviewReceiptCreate).toHaveBeenCalledTimes(1);
        expect(db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                facilityId: FACILITY_ID,
                entityId: REQUEST_ID,
                category: 'MOBILE_WORK_REVIEW',
                outcome: reviewStatus,
            }),
        }));
        expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
        expect(notifyMobileRecordChanged).toHaveBeenCalledTimes(1);
        expect(notifyMobileRecordChanged).toHaveBeenCalledWith({
            companyId: COMPANY_ID,
            facilityId: FACILITY_ID,
            userIds: ['crew-1'],
            actorId: USER_ID,
        });
    });

    it.each([UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'denies live %s review authority before idempotency or domain reads',
        async (role) => {
            const { db, service, mocks } = serviceFixture();
            const rank = {
                id: 'rank-review-denied', name: 'Legacy approver', level: 10, maxManageableLevel: null,
                canManagePersonnel: false, permissions: [] as string[], canApprove: true,
                canAssignPermissions: false, canCreateRanks: false,
                updatedAt: new Date('2026-08-12T09:59:00.000Z'), department: Department.TECHNICAL,
            };
            vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(DATABASE_NOW, livePrincipal(role, {
                rankId: role === UserRole.TECHNICIAN ? rank.id : null,
                rank: role === UserRole.TECHNICIAN ? rank : null,
            })));

            await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, {
                protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
                command: 'APPROVE', expectedVersion: 7, idempotencyKey: 'review-role-denied-0001',
            })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_APPROVAL_FORBIDDEN' });
            expect(mocks.mobileWorkOrderReviewReceiptFindFirst).not.toHaveBeenCalled();
            expect(db.workOrder.findFirst).not.toHaveBeenCalled();
            expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        },
    );

    it('denies read-only review authority before device, advisory, idempotency or domain access', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'),
        );

        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE', expectedVersion: 7, idempotencyKey: 'review-read-only-0001',
        })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });

        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptFindFirst).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptCreate).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('denies a manager after the exact facility assignment is revoked at the lock boundary', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.MANAGER),
        ));
        vi.mocked(db.$queryRaw).mockImplementation((async (query: unknown) => {
            const sql = queryText(query);
            if (sql.includes('FROM "facilities"')) {
                return [{ id: FACILITY_ID, sector: 'MARITIME', slaEnabled: false }];
            }
            if (sql.includes('FROM "facility_assignments"')) return [];
            return [{ id: 'device-id' }];
        }) as never);

        await expect(service.commandWorkOrder(mobileAuth(UserRole.MANAGER), REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE', expectedVersion: 7, idempotencyKey: 'review-revoked-facility-0001',
        })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        expect(mocks.mobileWorkOrderReviewReceiptFindFirst).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
    });

    it('replays only a hash-valid receipt after current authority and the advisory lock', async () => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.ADMIN),
        ));
        const command = {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE' as const, expectedVersion: 7, idempotencyKey: 'review-replay-command-0001',
        };
        const response = {
            review: {
                workOrderId: REQUEST_ID,
                recordId: MAINTENANCE_RECORD_ID,
                command: 'APPROVE' as const,
                status: 'APPROVED' as const,
                expectedVersion: 7,
                reviewedAt: DATABASE_NOW.toISOString(),
            },
            replayed: false,
        };
        mocks.mobileWorkOrderReviewReceiptFindFirst.mockResolvedValue({
            requestHash: computeCanonicalPayloadHash({ workOrderId: REQUEST_ID, ...command } as never),
            facilityId: FACILITY_ID,
            workOrderId: REQUEST_ID,
            maintenanceRecordId: MAINTENANCE_RECORD_ID,
            command: 'APPROVE',
            reviewStatus: 'APPROVED',
            expectedVersion: 7,
            reviewedAt: DATABASE_NOW,
            response,
            responseHash: computeCanonicalPayloadHash(response as never),
        });

        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .resolves.toEqual({ ...response, replayed: true });
        expect(notifyMobileRecordChanged).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptFindFirst).toHaveBeenCalledTimes(1);
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        const advisoryCall = vi.mocked(db.$queryRaw).mock.calls.findIndex(([query]) => (
            queryText(query).includes('pg_advisory_xact_lock')
        ));
        expect(advisoryCall).toBeGreaterThanOrEqual(0);
        expect(vi.mocked(assertMobileDomainMutationAllowed).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(db.$queryRaw).mock.invocationCallOrder[advisoryCall]!);
        expect(vi.mocked(db.$queryRaw).mock.invocationCallOrder[advisoryCall])
            .toBeLessThan(mocks.mobileWorkOrderReviewReceiptFindFirst.mock.invocationCallOrder[0]!);
    });

    it('rejects mismatched or corrupt receipts without domain effects', async () => {
        const { service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.ADMIN),
        ));
        const command = {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE' as const, expectedVersion: 7, idempotencyKey: 'review-invalid-receipt-0001',
        };
        mocks.mobileWorkOrderReviewReceiptFindFirst.mockResolvedValueOnce({
            requestHash: 'f'.repeat(64), responseHash: 'a'.repeat(64), response: {},
        });
        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        mocks.mobileWorkOrderReviewReceiptFindFirst.mockResolvedValueOnce({
            requestHash: computeCanonicalPayloadHash({ workOrderId: REQUEST_ID, ...command } as never),
            responseHash: 'a'.repeat(64),
            response: {},
        });
        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ statusCode: 500, code: 'MOBILE_WORK_REVIEW_RECEIPT_INVALID' });
        const wrongTargetResponse = {
            review: {
                workOrderId: '66666666-6666-4666-8666-666666666666',
                recordId: MAINTENANCE_RECORD_ID,
                command: 'APPROVE',
                status: 'APPROVED',
                expectedVersion: 7,
                reviewedAt: DATABASE_NOW.toISOString(),
            },
            replayed: false,
        };
        mocks.mobileWorkOrderReviewReceiptFindFirst.mockResolvedValueOnce({
            requestHash: computeCanonicalPayloadHash({ workOrderId: REQUEST_ID, ...command } as never),
            responseHash: computeCanonicalPayloadHash(wrongTargetResponse as never),
            response: wrongTargetResponse,
        });
        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ statusCode: 500, code: 'MOBILE_WORK_REVIEW_RECEIPT_INVALID' });
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptCreate).not.toHaveBeenCalled();
    });

    it.each([
        ['facilityId', (receipt: Record<string, unknown>) => { receipt.facilityId = '66666666-6666-4666-8666-666666666666'; }],
        ['workOrderId', (receipt: Record<string, unknown>) => { receipt.workOrderId = '66666666-6666-4666-8666-666666666666'; }],
        ['maintenanceRecordId', (receipt: Record<string, unknown>) => { receipt.maintenanceRecordId = '66666666-6666-4666-8666-666666666666'; }],
        ['command', (receipt: Record<string, unknown>) => { receipt.command = 'REQUEST_CORRECTION'; }],
        ['reviewStatus', (receipt: Record<string, unknown>) => { receipt.reviewStatus = 'REJECTED'; }],
        ['expectedVersion', (receipt: Record<string, unknown>) => { receipt.expectedVersion = 8; }],
        ['reviewedAt', (receipt: Record<string, unknown>) => { receipt.reviewedAt = new Date('2026-08-12T10:00:01.000Z'); }],
    ])('rejects a hash-valid review receipt with corrupt relational %s', async (_field, corrupt) => {
        const { service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.ADMIN),
        ));
        const command = {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE' as const, expectedVersion: 7, idempotencyKey: 'review-corrupt-column-0001',
        };
        const response = {
            review: {
                workOrderId: REQUEST_ID,
                recordId: MAINTENANCE_RECORD_ID,
                command: 'APPROVE' as const,
                status: 'APPROVED' as const,
                expectedVersion: 7,
                reviewedAt: DATABASE_NOW.toISOString(),
            },
            replayed: false,
        };
        const receipt: Record<string, unknown> = {
            requestHash: computeCanonicalPayloadHash({ workOrderId: REQUEST_ID, ...command } as never),
            facilityId: FACILITY_ID,
            workOrderId: REQUEST_ID,
            maintenanceRecordId: MAINTENANCE_RECORD_ID,
            command: 'APPROVE',
            reviewStatus: 'APPROVED',
            expectedVersion: 7,
            reviewedAt: DATABASE_NOW,
            response,
            responseHash: computeCanonicalPayloadHash(response as never),
        };
        corrupt(receipt);
        mocks.mobileWorkOrderReviewReceiptFindFirst.mockResolvedValue(receipt);

        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ statusCode: 500, code: 'MOBILE_WORK_REVIEW_RECEIPT_INVALID' });
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptCreate).not.toHaveBeenCalled();
        expect(mocks.transactionDb.activityLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['persisted replay flag', 500, 'MOBILE_WORK_REVIEW_RECEIPT_INVALID', (receipt: Record<string, unknown>) => {
            const response = { ...(receipt.response as Record<string, unknown>), replayed: true };
            receipt.response = response;
            receipt.responseHash = computeCanonicalPayloadHash(response as never);
        }],
        ['response hash', 500, 'MOBILE_WORK_REVIEW_RECEIPT_INVALID', (receipt: Record<string, unknown>) => {
            receipt.responseHash = 'f'.repeat(64);
        }],
        ['idempotency key body', 409, 'IDEMPOTENCY_MISMATCH', (receipt: Record<string, unknown>) => {
            receipt.requestHash = computeCanonicalPayloadHash({
                workOrderId: REQUEST_ID,
                protocolVersion: 2,
                schemaVersion: 1,
                facilityId: FACILITY_ID,
                command: 'APPROVE',
                expectedVersion: 8,
                idempotencyKey: 'review-integrity-boundary-0001',
            } as never);
        }],
    ])('rejects corrupt review receipt %s without effects', async (_scenario, statusCode, code, corrupt) => {
        const { service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.ADMIN),
        ));
        const command = {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE' as const, expectedVersion: 7, idempotencyKey: 'review-integrity-boundary-0001',
        };
        const response = {
            review: {
                workOrderId: REQUEST_ID,
                recordId: MAINTENANCE_RECORD_ID,
                command: 'APPROVE' as const,
                status: 'APPROVED' as const,
                expectedVersion: 7,
                reviewedAt: DATABASE_NOW.toISOString(),
            },
            replayed: false,
        };
        const receipt: Record<string, unknown> = {
            requestHash: computeCanonicalPayloadHash({ workOrderId: REQUEST_ID, ...command } as never),
            facilityId: FACILITY_ID,
            workOrderId: REQUEST_ID,
            maintenanceRecordId: MAINTENANCE_RECORD_ID,
            command: 'APPROVE',
            reviewStatus: 'APPROVED',
            expectedVersion: 7,
            reviewedAt: DATABASE_NOW,
            response,
            responseHash: computeCanonicalPayloadHash(response as never),
        };
        corrupt(receipt);
        mocks.mobileWorkOrderReviewReceiptFindFirst.mockResolvedValue(receipt);

        await expect(service.commandWorkOrder(mobileAuth(UserRole.ADMIN), REQUEST_ID, command))
            .rejects.toMatchObject({ statusCode, code });
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptCreate).not.toHaveBeenCalled();
        expect(mocks.transactionDb.activityLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['stale version', pendingReviewWorkOrder(), 6, 'MOBILE_VERSION_CONFLICT'],
        ['non-completed work', pendingReviewWorkOrder({ status: 'IN_PROGRESS' }), 7, 'MOBILE_WORK_REVIEW_NOT_PENDING'],
        ['review already resolved', pendingReviewWorkOrder({ maintenanceRecord: { id: MAINTENANCE_RECORD_ID, status: 'APPROVED', reviewComment: null } }), 7, 'MOBILE_WORK_REVIEW_NOT_PENDING'],
    ])('rejects %s with no receipt or domain write', async (_scenario, row, expectedVersion, code) => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValue(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.SUPER_ADMIN),
        ));
        vi.mocked(db.workOrder.findFirst).mockResolvedValue(row as never);
        await expect(service.commandWorkOrder(mobileAuth(UserRole.SUPER_ADMIN), REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE', expectedVersion, idempotencyKey: 'review-precondition-0001',
        })).rejects.toMatchObject({ statusCode: 409, code });
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptCreate).not.toHaveBeenCalled();
    });

    it('projects requests, assets, QR records, assigned work, inbox and operational state from server scope', async () => {
        const timestamp = new Date('2026-08-12T10:00:00.000Z');
        const workOrder = {
            id: REQUEST_ID,
            facilityId: FACILITY_ID,
            createdById: USER_ID,
            assignedToId: USER_ID,
            assignedToNameSnapshot: 'Crew',
            workOrderNumber: 'WO-1',
            title: 'Hydraulic leak',
            description: 'Leak below pump housing',
            type: 'CORRECTIVE',
            priority: 'HIGH',
            status: 'OPEN',
            version: 3,
            dueDate: timestamp,
            updatedAt: timestamp,
            createdAt: timestamp,
            partId: '77777777-7777-4777-8777-777777777777',
            partNameSnapshot: 'Pump',
            waitReasonCode: null,
            waitReasonNote: null,
            waitingSince: null,
            laborCost: 10,
            partsSubtotal: 20,
            otherCost: 5,
            totalCost: 35,
            facility: { id: FACILITY_ID, name: 'Engine room' },
            part: {
                id: '77777777-7777-4777-8777-777777777777', name: 'Pump', partNumber: 'P-1',
                runningHoursEnabled: true, currentRunningHours: 120, version: 2,
            },
            checklist: [{ id: 'check-1', description: 'Inspect', isCompleted: false, sortOrder: 1 }],
            comments: [{ id: 'comment-1', content: 'Ready', userNameSnapshot: 'Crew', createdAt: timestamp }],
            maintenanceRecord: { id: 'record-1', status: 'PENDING', reviewComment: null },
        };
        const asset = {
            id: workOrder.part.id,
            name: 'Pump',
            partNumber: 'P-1',
            description: 'Main pump',
            criticality: 'HIGH',
            runningHoursEnabled: true,
            currentRunningHours: 120,
            version: 2,
            lastMaintenanceDate: timestamp,
            nextMaintenanceDate: timestamp,
            updatedAt: timestamp,
            system: { id: 'system-1', name: 'Hydraulics' },
        };
        const futureRetryAt = new Date(timestamp.getTime() + 5 * 60_000);
        const db = {
            workOrder: {
                findMany: vi.fn().mockResolvedValue([workOrder]),
                findFirst: vi.fn().mockResolvedValue(workOrder),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                groupBy: vi.fn().mockResolvedValue([{ status: 'OPEN', _count: { _all: 2 } }]),
            },
            part: { findMany: vi.fn().mockResolvedValue([asset]), findFirst: vi.fn().mockResolvedValue(asset) },
            facility: { findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID, name: 'Engine room' }) },
            system: { findFirst: vi.fn().mockResolvedValue({ id: '88888888-8888-4888-8888-888888888888', name: 'Hydraulics' }) },
            timeEntry: { findFirst: vi.fn().mockResolvedValue({ id: 'timer-1', startTime: timestamp }) },
            inventoryItem: {
                findMany: vi.fn().mockResolvedValue([{ id: 'stock-1', name: 'Seal', partNumber: 'S-1', unit: 'PCS', currentStock: 4, version: 1 }]),
                count: vi.fn().mockResolvedValue(1),
            },
            mobileSyncOperation: {
                findMany: vi.fn().mockImplementation(async (input: { where: { deviceId: string } }) => ([{
                    id: 'sync-1', opId: '99999999-9999-4999-8999-999999999999', entityType: 'WorkOrder',
                    entityId: REQUEST_ID, operationType: 'WORK_ORDER_START', status: 'RETRYABLE', baseVersion: '3',
                    errorCode: 'MOBILE_TRANSIENT_FAILURE', availableAt: futureRetryAt, updatedAt: timestamp,
                    deviceId: 'device-id',
                }, {
                    id: 'sync-2', opId: '88888888-9999-4999-8999-999999999999', entityType: 'WorkOrder',
                    entityId: REQUEST_ID, operationType: 'WORK_ORDER_START', status: 'CONFLICT', baseVersion: '3',
                    errorCode: 'MOBILE_VERSION_CONFLICT', availableAt: timestamp, updatedAt: timestamp,
                    deviceId: 'device-id',
                }, {
                    id: 'sync-foreign-device', opId: '77777777-9999-4999-8999-999999999999', entityType: 'WorkOrder',
                    entityId: REQUEST_ID, operationType: 'WORK_ORDER_START', status: 'RETRYABLE', baseVersion: '3',
                    errorCode: 'MOBILE_TRANSIENT_FAILURE', availableAt: timestamp, updatedAt: timestamp,
                    deviceId: 'other-device-id',
                }].filter((row) => row.deviceId === input.where.deviceId))),
                count: vi.fn().mockResolvedValue(2),
            },
            maintenanceRecord: { count: vi.fn().mockResolvedValue(1) },
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id' }) },
            user: { findFirst: vi.fn().mockResolvedValue(null) },
            $queryRaw: vi.fn().mockResolvedValue([{ id: 'device-id' }]),
            $transaction: vi.fn(),
        } as unknown as TenantPrismaClient;
        vi.mocked(db.$transaction).mockImplementation(async (work) => work(db as never) as never);
        const fullFacility: MobileAuthorizedFacility = {
            ...facility,
            capabilities: {
                ...capabilities,
                'maintenance.read': true,
                'work-orders.read': true,
                'inventory.read': true,
                'inventory.write': true,
            },
        };
        const service = createMobileFieldOperationsService({
            tenantDb: () => db,
            resolveFacility: (async () => fullFacility) as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
            now: () => timestamp,
        });
        const admin = mobileAuth(UserRole.ADMIN);

        await expect(service.listRequests(admin, { facilityId: FACILITY_ID, limit: 10 })).resolves.toMatchObject({ requests: [{ id: REQUEST_ID }] });
        await expect(service.getRequest(admin, FACILITY_ID, REQUEST_ID)).resolves.toMatchObject({ id: REQUEST_ID });
        await expect(service.searchAssets(admin, { facilityId: FACILITY_ID, query: 'pump', limit: 10 })).resolves.toMatchObject({ assets: [{ id: asset.id }] });
        await expect(service.getAsset(admin, FACILITY_ID, asset.id)).resolves.toMatchObject({ id: asset.id, updatedAt: timestamp.toISOString() });
        await expect(service.authorizeQr(admin, { protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, qrValue: `/scan/facility/${FACILITY_ID}` }))
            .resolves.toMatchObject({ target: 'FACILITY', recordId: FACILITY_ID, authorized: true });
        await expect(service.authorizeQr(admin, { protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, qrValue: `/scan/system/88888888-8888-4888-8888-888888888888` }))
            .resolves.toMatchObject({ target: 'SYSTEM' });
        await expect(service.authorizeQr(admin, { protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, qrValue: `/scan/part/${asset.id}` }))
            .resolves.toMatchObject({ target: 'ASSET' });

        await expect(service.getWorkOrder(admin, FACILITY_ID, REQUEST_ID)).resolves.toMatchObject({
            workOrder: { id: REQUEST_ID, costs: { total: 35 } },
            timer: { id: 'timer-1' },
            inventoryItems: [{ id: 'stock-1', currentStock: '4' }],
        });
        // A web photo-only comment is stored with empty text; the app schema requires content.
        vi.mocked(db.workOrder.findFirst).mockResolvedValueOnce({
            ...workOrder,
            comments: [{ id: '66666666-6666-4666-8666-666666666666', content: '', userNameSnapshot: 'Chief', createdAt: timestamp }],
        } as never);
        const photoOnly = await service.getWorkOrder(admin, FACILITY_ID, REQUEST_ID);
        // The fixture's other ids are not UUIDs, so check the comments against the shipped app schema.
        const comments = MobileWorkOrderDetailResponseSchema.shape.workOrder.shape.comments.parse(photoOnly.workOrder.comments);
        expect(comments).toEqual([expect.objectContaining({ content: 'Photo attached', authorName: 'Chief' })]);
        await expect(service.commandWorkOrder(admin, REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1,
            facilityId: FACILITY_ID, command: 'DEFER', expectedVersion: 3, reasonCode: 'WAIT_PART', note: 'Seal ordered',
        } as never)).resolves.toMatchObject({ workOrder: { id: REQUEST_ID } });
        const inbox = await service.getInbox(admin, { facilityId: FACILITY_ID, limit: 10 });
        expect(inbox).toMatchObject({
            items: expect.arrayContaining([
                expect.objectContaining({
                    kind: 'SYNC_ATTENTION',
                    recordId: '99999999-9999-4999-8999-999999999999',
                    allowedActions: ['RETRY', 'DEFER'],
                    retryAt: futureRetryAt.toISOString(),
                }),
                expect.objectContaining({
                    kind: 'SYNC_ATTENTION',
                    recordId: '88888888-9999-4999-8999-999999999999',
                    state: 'CONFLICT',
                    retryAt: null,
                }),
                expect.objectContaining({ kind: 'WORK_ORDER', approvalStatus: 'PENDING', assigneeName: 'Crew' }),
            ]),
        });
        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ assignedToNameSnapshot: true, maintenanceRecord: { select: { status: true } } }),
        }));
        // Requesters keep the approval state of their own request but never see who it is assigned to.
        const requesterInbox = await service.getInbox(mobileAuth(UserRole.REQUESTER), { facilityId: FACILITY_ID, limit: 10 });
        const ownRequest = requesterInbox.items.find((item) => item.kind === 'OWN_REQUEST');
        expect(ownRequest).toMatchObject({ approvalStatus: 'PENDING' });
        expect(ownRequest).not.toHaveProperty('assigneeName');
        expect(inbox.items).not.toContainEqual(expect.objectContaining({
            recordId: '77777777-9999-4999-8999-999999999999',
        }));
        expect(db.mobileSyncOperation.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                facilityId: FACILITY_ID,
                userId: USER_ID,
                deviceId: 'device-id',
            }),
            select: expect.objectContaining({ availableAt: true }),
        }));
        const attentionQuery = vi.mocked(db.mobileSyncOperation.findMany).mock.calls[0]![0];
        if (!attentionQuery) throw new Error('Expected sync-attention query arguments');
        expect(attentionQuery.where).not.toHaveProperty('availableAt');
        await expect(service.getOperationalProjection(admin, { facilityId: FACILITY_ID, limit: 10 })).resolves.toEqual({
            facilityId: FACILITY_ID,
            workByStatus: { OPEN: 2 },
            pendingApprovals: 1,
            syncAttention: 2,
            outOfStockItems: 1,
            generatedAt: timestamp.toISOString(),
        });
        await expect(service.authorizeDeepLink(admin, { target: 'INBOX', facilityId: FACILITY_ID } as never))
            .resolves.toEqual({ authorized: true, path: `/inbox?facilityId=${encodeURIComponent(FACILITY_ID)}` });
        await expect(service.authorizeDeepLink(admin, { target: 'WORK_ORDER', facilityId: FACILITY_ID, recordId: REQUEST_ID } as never))
            .resolves.toEqual({ authorized: true, path: `/work/${REQUEST_ID}` });
        await expect(service.authorizeDeepLink(admin, { target: 'REQUEST', facilityId: FACILITY_ID, recordId: REQUEST_ID } as never))
            .resolves.toEqual({ authorized: true, path: `/requests/${REQUEST_ID}` });
        await expect(service.authorizeDeepLink(admin, { target: 'ASSET', facilityId: FACILITY_ID, recordId: asset.id } as never))
            .resolves.toEqual({ authorized: true, path: `/assets/${asset.id}` });
        await expect(service.assertRealtimeEnabled(admin)).rejects.toMatchObject({ code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });
    });

    it('authorizes realtime rooms only with current device and user authorization state', async () => {
        const timestamp = new Date('2026-08-12T10:00:00Z');
        const user: UserAuthorizationState = {
            id: USER_ID,
            companyId: COMPANY_ID,
            email: 'crew@example.test',
            passwordHash: 'hash',
            role: UserRole.ADMIN,
            invitedById: null,
            rankId: null,
            status: 'APPROVED',
            isActive: true,
            securityVersion: 1,
            emailVerified: true,
            deletedAt: null,
            mobileDeletionRequestedAt: null,
            createdAt: timestamp,
            updatedAt: timestamp,
            rank: null,
        };
        const fingerprint = buildUserAuthorizationVersion(user);
        const db = {
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({
                id: 'device-id', companyId: COMPANY_ID, userId: USER_ID, sessionId: 'session-id', authzFingerprint: fingerprint,
            }) },
            workOrder: { findFirst: vi.fn().mockResolvedValue(null) },
        } as unknown as TenantPrismaClient;
        vi.mocked(readMobileAccountAuthority).mockResolvedValue(fullAuthority(
            timestamp,
            livePrincipal(
                UserRole.ADMIN,
                user as unknown as Partial<MobileAccountAuthorityPrincipal>,
            ),
        ));
        const service = createMobileFieldOperationsService({
            tenantDb: () => db,
            resolveFacility: (async () => ({ ...facility, capabilities: { ...capabilities, 'work-orders.read': true } })) as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
            now: () => timestamp,
        });
        const auth = { ...mobileAuth(UserRole.ADMIN), authzFingerprint: fingerprint };
        await expect(service.assertRealtimeEnabled(auth)).resolves.toMatchObject({
            accountAccess: { mode: 'FULL' },
            accountAccessRevision: 'a'.repeat(64),
            authzFingerprint: fingerprint,
        });
        await expect(service.authorizeRealtimeSubscription(auth, {
            protocolVersion: 2, schemaVersion: 1, topic: 'INBOX', facilityId: FACILITY_ID,
        } as never)).resolves.toEqual({ room: `mobile:${COMPANY_ID}:${FACILITY_ID}:inbox:${USER_ID}` });

        vi.mocked(db.mobileDevice.findFirst).mockResolvedValueOnce({
            id: 'device-id', companyId: COMPANY_ID, userId: USER_ID, sessionId: 'session-id', authzFingerprint: 'stale',
        } as never);
        await expect(service.assertRealtimeEnabled(auth)).rejects.toMatchObject({ code: 'MOBILE_AUTHORIZATION_CHANGED' });
    });

    it('rebinds realtime reads to a scoped live read-only authority revision', async () => {
        const timestamp = new Date('2026-08-12T10:00:00Z');
        const currentPrincipal = livePrincipal(UserRole.TECHNICIAN);
        const fingerprint = buildUserAuthorizationVersion(currentPrincipal as unknown as UserAuthorizationState);
        vi.mocked(readMobileAccountAuthority).mockResolvedValueOnce({
            ...fullAuthority(timestamp, currentPrincipal),
            accountAccess: {
                state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-13T10:00:00.000Z' },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
            accountAccessRevision: 'c'.repeat(64),
        });
        const db = {
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({
                id: 'device-id', companyId: COMPANY_ID, userId: USER_ID, sessionId: 'session-id', authzFingerprint: fingerprint,
            }) },
            workOrder: { findFirst: vi.fn().mockResolvedValue(null) },
        } as unknown as TenantPrismaClient;
        const resolveFacility = vi.fn(async () => ({
            ...facility,
            capabilities: { ...capabilities, 'work-orders.read': true },
        }));
        const service = createMobileFieldOperationsService({
            tenantDb: () => db,
            resolveFacility: resolveFacility as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
        });
        const stale = {
            ...mobileAuth(UserRole.TECHNICIAN),
            authzFingerprint: fingerprint,
            accountAccessRevision: 'b'.repeat(64),
        };

        const current = await service.assertRealtimeEnabled(stale);
        expect(current).toMatchObject({
            accessToken: 'test-access-token',
            accountAccess: { state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' },
            accountAccessRevision: 'c'.repeat(64),
        });
        await expect(service.authorizeRealtimeSubscription(current, {
            protocolVersion: 2, schemaVersion: 1, topic: 'INBOX', facilityId: FACILITY_ID,
        } as never)).resolves.toEqual({ room: `mobile:${COMPANY_ID}:${FACILITY_ID}:inbox:${USER_ID}` });
        expect(resolveFacility).toHaveBeenCalledWith(db, expect.objectContaining({
            accountAccess: { state: 'READ_ONLY_GRACE', mode: 'READ_ONLY', dates: expect.any(Object), support: expect.any(Object), checkoutEnabled: false },
            accountAccessRevision: 'c'.repeat(64),
        }), FACILITY_ID);
    });

    it('fails realtime closed before device and facility reads for blocked or malformed account authority', async () => {
        const db = {
            mobileDevice: { findFirst: vi.fn() },
        } as unknown as TenantPrismaClient;
        const resolveFacility = vi.fn();
        const service = createMobileFieldOperationsService({
            tenantDb: () => db,
            resolveFacility: resolveFacility as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
        });
        const auth = mobileAuth(UserRole.TECHNICIAN);

        vi.mocked(readMobileAccountAuthority).mockResolvedValueOnce({
            ...fullAuthority(DATABASE_NOW, livePrincipal()),
            accountAccess: {
                state: 'SUSPENDED', mode: 'BLOCKED',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
        });
        await expect(service.assertRealtimeEnabled(auth)).rejects.toMatchObject({
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });

        vi.mocked(readMobileAccountAuthority).mockResolvedValueOnce({
            ...fullAuthority(DATABASE_NOW, null),
            graphStatus: 'MALFORMED',
        });
        await expect(service.assertRealtimeEnabled(auth)).rejects.toMatchObject({
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(resolveFacility).not.toHaveBeenCalled();
    });

    it('fails closed on missing records, malformed QR, stale work versions, oversized projections and non-admin operations', async () => {
        const db = {
            workOrder: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
            part: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
            facility: { findFirst: vi.fn().mockResolvedValue(null) },
            system: { findFirst: vi.fn().mockResolvedValue(null) },
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: { mobileRealtimeDisabled: true } }) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue(null) },
            user: { findFirst: vi.fn().mockResolvedValue(null) },
        } as unknown as TenantPrismaClient;
        const service = createMobileFieldOperationsService({
            tenantDb: () => db,
            resolveFacility: (async () => ({
                ...facility,
                capabilities: { ...capabilities, 'maintenance.read': true, 'work-orders.read': true },
            })) as unknown as typeof import('./mobileFieldAccessService').resolveMobileFieldFacility,
        });
        const admin = mobileAuth(UserRole.ADMIN);
        await expect(service.getRequest(admin, FACILITY_ID, REQUEST_ID)).rejects.toMatchObject({ code: 'MOBILE_REQUEST_NOT_FOUND' });
        await expect(service.getAsset(admin, FACILITY_ID, REQUEST_ID)).rejects.toMatchObject({ code: 'MOBILE_ASSET_NOT_FOUND' });
        await expect(service.authorizeQr(admin, { protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, qrValue: 'https://x.invalid/scan/part/not-a-uuid?q=x' }))
            .rejects.toMatchObject({ code: 'MOBILE_QR_INVALID' });
        await expect(service.authorizeQr(admin, { protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID, qrValue: `/scan/part/${REQUEST_ID}` }))
            .rejects.toMatchObject({ code: 'MOBILE_QR_RECORD_NOT_FOUND' });
        await expect(service.getWorkOrder(admin, FACILITY_ID, REQUEST_ID)).rejects.toMatchObject({ code: 'MOBILE_WORK_ORDER_NOT_FOUND' });
        await expect(service.getOperationalProjection(mobileAuth(UserRole.TECHNICIAN), { facilityId: FACILITY_ID, limit: 10 }))
            .rejects.toMatchObject({ code: 'MOBILE_OPERATIONAL_VIEW_FORBIDDEN' });
        vi.mocked(readMobileAccountAuthority).mockResolvedValueOnce(fullAuthority(
            DATABASE_NOW,
            livePrincipal(UserRole.ADMIN, {
                company: {
                    ...livePrincipal().company,
                    features: { mobileRealtimeDisabled: true },
                },
            }),
        ));
        await expect(service.assertRealtimeEnabled(admin)).rejects.toMatchObject({ code: 'MOBILE_REALTIME_DISABLED' });
    });
});


describe.each(['recovery', 'review'] as const)('%s serialization error boundary', (workflow) => {
    function rawFailure(sqlState?: string) {
        return new Prisma.PrismaClientKnownRequestError('Raw query failed', {
            code: 'P2010',
            clientVersion: Prisma.prismaVersion.client,
            meta: sqlState === undefined ? { message: 'serialization failure 40001' } : { code: sqlState },
        });
    }

    function invoke(service: ReturnType<typeof createMobileFieldOperationsService>) {
        if (workflow === 'recovery') {
            return service.recoverSyncOperation(mobileAuth(UserRole.TECHNICIAN), {
                protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
                operationId: MAINTENANCE_RECORD_ID, action: 'RETRY', expectedState: 'RETRYABLE',
                expectedBaseVersion: '3', idempotencyKey: 'serialization-boundary-recovery',
            });
        }
        return service.commandWorkOrder(mobileAuth(UserRole.MANAGER), REQUEST_ID, {
            protocolVersion: 2, schemaVersion: 1, facilityId: FACILITY_ID,
            command: 'APPROVE', expectedVersion: 7, idempotencyKey: 'serialization-boundary-review',
        });
    }

    function assertNoDomainEffects(db: TenantPrismaClient, mocks: ReturnType<typeof serviceFixture>['mocks']) {
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
        expect(db.workOrder.updateMany).not.toHaveBeenCalled();
        expect(mocks.mobileSyncOperationFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncOperationUpdateMany).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileSyncRecoveryReceiptCreate).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptFindFirst).not.toHaveBeenCalled();
        expect(mocks.mobileWorkOrderReviewReceiptCreate).not.toHaveBeenCalled();
        expect(mocks.reviewMaintenanceRecordMock).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    }

    it('restarts the complete transaction on raw SQL 40001 and denies a newly read-only authority before any domain access', async () => {
        const { db, service, mocks } = serviceFixture();
        const order: string[] = [];
        const role = workflow === 'recovery' ? UserRole.TECHNICIAN : UserRole.MANAGER;
        vi.mocked(assertMobileDomainMutationAllowed)
            .mockImplementationOnce(async () => {
                order.push('authority');
                return fullAuthority(DATABASE_NOW, livePrincipal(role));
            })
            .mockImplementationOnce(async () => {
                order.push('authority');
                throw new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only');
            });
        mocks.resolveFacilityMock.mockImplementationOnce(async () => {
            order.push('facility');
            return facility;
        });
        const originalQuery = mocks.queryRawMock.getMockImplementation()!;
        mocks.queryRawMock.mockImplementation(async (query: unknown) => {
            if (queryText(query).includes('FROM "facilities"')) {
                order.push('facility-lock');
                throw rawFailure('40001');
            }
            return originalQuery(query);
        });

        await expect(invoke(service)).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(order).toEqual(['authority', 'facility', 'facility-lock', 'authority']);
        expect(db.$transaction).toHaveBeenCalledTimes(2);
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(2);
        for (const [tx, scope] of vi.mocked(assertMobileDomainMutationAllowed).mock.calls) {
            expect(tx).toBe(mocks.transactionDb);
            expect(scope).toEqual({ companyId: COMPANY_ID, principalId: USER_ID });
        }
        expect(mocks.resolveFacilityMock).toHaveBeenCalledTimes(1);
        assertNoDomainEffects(db, mocks);
    });

    it.each(['P2034', 'P2010'] as const)('caps %s conflicts at exactly three complete transaction attempts', async (code) => {
        const { db, service, mocks } = serviceFixture();
        const error = code === 'P2010' ? rawFailure('40001') : new Prisma.PrismaClientKnownRequestError(
            'Transaction conflict', { code, clientVersion: Prisma.prismaVersion.client },
        );
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValue(error);

        await expect(invoke(service)).rejects.toMatchObject({
            statusCode: 409,
            code: workflow === 'recovery' ? 'MOBILE_RECOVERY_CONCURRENT_UPDATE' : 'MOBILE_WORK_REVIEW_CONCURRENT_UPDATE',
        });
        expect(db.$transaction).toHaveBeenCalledTimes(3);
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(3);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        assertNoDomainEffects(db, mocks);
    });

    it.each(['42601', '42P01', '23505', '23514', '42501', '40002', '40P01', undefined])(
        'propagates unrelated raw SQLSTATE %s unchanged without retry or domain access', async (sqlState) => {
            const { db, service, mocks } = serviceFixture();
            const error = rawFailure(sqlState);
            vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValue(error);

            await expect(invoke(service)).rejects.toBe(error);
            expect(db.$transaction).toHaveBeenCalledTimes(1);
            expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(1);
            expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
            assertNoDomainEffects(db, mocks);
        },
    );

    it.each([
        { code: 'P2003', meta: { code: '40001' } },
        { code: 'P2010', meta: { code: 40001 } },
        { code: 'P2010', meta: null },
        { code: '40001' },
        new Error('P2034 serialization failure 40001'),
    ])('does not infer a retry from arbitrary error shape or message %j', async (error) => {
        const { db, service, mocks } = serviceFixture();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValue(error);

        await expect(invoke(service)).rejects.toBe(error);
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(1);
        expect(mocks.resolveFacilityMock).not.toHaveBeenCalled();
        assertNoDomainEffects(db, mocks);
    });
});
