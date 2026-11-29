import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileMyWorkSnapshotPayloadSchema, type MobileSyncBatchRequest } from '@neryth/shared/mobile';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { createMobileTokenService, toMobileWireAuthzVersion } from './mobileTokenService';
import { computeCanonicalPayloadHash, mobileOperationSigningBytes } from './mobileSyncProtocol';
import {
    buildLegacyUserAuthorizationVersion,
    buildUserAuthorizationVersion,
    type UserAuthorizationState,
} from '../utils/userAuthorizationVersion';
import {
    assertMobileDomainMutationAllowed,
    readMobileAccountAuthority,
    type MobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';
import { createMobileSyncService } from './mobileSyncService';

vi.mock('./mobileAccountAuthorityService', async (importOriginal) => ({
    ...await importOriginal<typeof import('./mobileAccountAuthorityService')>(),
    assertMobileDomainMutationAllowed: vi.fn(),
    readMobileAccountAuthority: vi.fn(),
}));

const ids = {
    company: '00000000-0000-4000-8000-000000000001',
    user: '00000000-0000-4000-8000-000000000002',
    device: '00000000-0000-4000-8000-000000000003',
    session: '00000000-0000-4000-8000-000000000004',
    facility: '00000000-0000-4000-8000-000000000005',
    batch: '00000000-0000-4000-8000-000000000006',
    operation: '00000000-0000-4000-8000-000000000007',
    workOrder: '00000000-0000-4000-8000-000000000008',
};
const NOW = new Date('2026-08-12T10:00:00.000Z');

function livePrincipal(
    role: UserRole = UserRole.TECHNICIAN,
    overrides: Partial<MobileAccountAuthorityPrincipal> = {},
): MobileAccountAuthorityPrincipal {
    return {
        id: ids.user,
        companyId: ids.company,
        email: 'crew@example.com',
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
        company: {
            id: ids.company,
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
            suspendedAt: null,
            subscriptionStartDate: new Date('2026-01-01T00:00:00.000Z'),
            supportEmail: null,
            supportUrl: null,
            features: {},
            updatedAt: new Date('2026-08-12T09:59:00.000Z'),
            subscription: {
                id: '00000000-0000-4000-8000-000000000020',
                companyId: ids.company,
                status: 'ACTIVE',
                source: 'ADMIN',
                trialStartedAt: null,
                trialEndsAt: null,
                readOnlyEndsAt: null,
                currentPeriodEnd: null,
                canceledAt: null,
                endedAt: null,
                version: 1,
                updatedAt: new Date('2026-08-12T09:59:00.000Z'),
            },
            selfServiceEnrollment: null,
        },
        ...overrides,
    };
}

const LIVE_PRINCIPAL = livePrincipal();
const FINGERPRINT = buildUserAuthorizationVersion(LIVE_PRINCIPAL as unknown as UserAuthorizationState);

function authority(
    mode: 'FULL' | 'READ_ONLY' | 'BLOCKED' = 'FULL',
    principal: MobileAccountAuthorityPrincipal | null = LIVE_PRINCIPAL,
    databaseNow = NOW,
    accountAccessRevision = 'b'.repeat(64),
): MobileAccountAuthority {
    const accountAccess: MobileAccountAuthority['accountAccess'] = mode === 'FULL'
        ? {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        }
        : mode === 'READ_ONLY'
            ? {
                state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
                support: { email: null, url: null }, checkoutEnabled: false,
            }
            : {
                state: 'SUSPENDED', mode: 'BLOCKED',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
                support: { email: null, url: null }, checkoutEnabled: false,
            };
    return {
        accountAccess,
        accountAccessRevision,
        databaseNow,
        graphStatus: principal ? 'SCOPED' : 'MISSING',
        principal,
    };
}

beforeEach(() => {
    vi.mocked(assertMobileDomainMutationAllowed).mockReset().mockResolvedValue(authority());
    vi.mocked(readMobileAccountAuthority).mockReset().mockResolvedValue(authority());
});

type StoredBatch = Record<string, unknown>;
type StoredOperation = Record<string, unknown>;
type QueryInput = { where?: Record<string, unknown>; data?: Record<string, unknown> };

function context(role: UserRole = UserRole.TECHNICIAN): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access',
        authzFingerprint: FINGERPRINT,
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        device: { id: ids.device, sessionId: ids.session, userId: ids.user, companyId: ids.company, platform: 'IOS' },
        user: { id: ids.user, companyId: ids.company, email: 'crew@example.com', name: 'Crew', role, rank: null },
    };
}

function buildBatch(
    protocolVersion = 2,
    accountAccessRevision = 'b'.repeat(64),
    leaseIssuedAt = NOW,
    leaseExpiresAt = new Date(leaseIssuedAt.getTime() + 3_600_000),
): {
    batch: MobileSyncBatchRequest;
    publicKey: string;
    privateKey: crypto.KeyObject;
    tokenService: ReturnType<typeof createMobileTokenService>;
} {
    const keys = crypto.generateKeyPairSync('ed25519');
    const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
    const tokenService = createMobileTokenService('mobile-sync-service-test-secret-that-is-long-enough');
    const offlineLeaseToken = tokenService.issueLeaseToken({
        companyId: ids.company,
        userId: ids.user,
        facilityId: ids.facility,
        deviceId: ids.device,
        deviceSessionId: ids.session,
        leaseId: '00000000-0000-4000-8000-000000000009',
        authzVersion: FINGERPRINT,
        protocolVersion,
        ...(protocolVersion === 2 ? { accountAccessRevision } : {}),
        expiresAtSeconds: Math.floor(leaseExpiresAt.getTime() / 1_000),
    }, Math.floor(leaseIssuedAt.getTime() / 1_000));
    const operation: Record<string, unknown> = {
        protocolVersion,
        schemaVersion: 1,
        opId: ids.operation,
        batchId: ids.batch,
        deviceId: ids.device,
        principalId: ids.user,
        companyId: ids.company,
        facilityId: ids.facility,
        authzVersion: toMobileWireAuthzVersion(FINGERPRINT),
        operationType: 'COMMENT_APPEND',
        entityType: 'WorkOrder',
        entityId: ids.workOrder,
        baseVersion: null,
        clientTimestamp: NOW.toISOString(),
        payload: { content: 'Inspected pump' },
        payloadHash: '',
        dependencyIds: [],
        idempotencyKey: 'mobile-comment-operation-1',
        deviceSignature: '',
        state: 'QUEUED',
    };
    operation.payloadHash = computeCanonicalPayloadHash(operation.payload as never);
    operation.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(operation), keys.privateKey).toString('base64url');
    return {
        publicKey,
        privateKey: keys.privateKey,
        tokenService,
        batch: {
            protocolVersion,
            schemaVersion: 1,
            batchId: ids.batch,
            deviceId: ids.device,
            principalId: ids.user,
            companyId: ids.company,
            facilityId: ids.facility,
            authzVersion: toMobileWireAuthzVersion(FINGERPRINT),
            offlineLeaseToken,
            clientTimestamp: NOW.toISOString(),
            operations: [operation] as never,
        },
    };
}

function record(input: unknown): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
    return input as Record<string, unknown>;
}

function database(publicKey: string, options: {
    assigned?: boolean;
    failCreate?: boolean;
    originalOperation?: Record<string, unknown> | null;
    correctionIntent?: boolean;
    operationInsertError?: unknown;
    authoritySqlError?: unknown;
} = {}) {
    const batches: StoredBatch[] = [];
    const operations: StoredOperation[] = [];
    const audit = vi.fn().mockResolvedValue({});
    const db: Record<string, unknown> = {};
    const batchModel = {
        findFirst: vi.fn(async (input: unknown) => {
            const where = record(record(input).where);
            return batches.find((batch) => batch.id === where.id
                && batch.userId === where.userId
                && batch.deviceId === where.deviceId) ?? null;
        }),
        create: vi.fn(async (input: unknown) => {
            if (options.failCreate) throw { code: 'P2002' };
            const data = record(record(input).data);
            const row: StoredBatch = { ...data, status: 'ACCEPTED', acceptedAt: NOW };
            batches.push(row);
            return row;
        }),
    };
    const operationModel = {
        findFirst: vi.fn().mockImplementation(async () => options.originalOperation ?? null),
        findMany: vi.fn(async (input: unknown) => {
            const where = record(record(input).where);
            const opIdFilter = record(where.opId).in;
            if (Array.isArray(opIdFilter)) return operations.filter((operation) => opIdFilter.includes(operation.opId));
            return operations.filter((operation) => operation.batchId === where.batchId);
        }),
        create: vi.fn(async () => { throw new Error('Operation model JSON writes must not be used'); }),
    };
    Object.assign(db, {
        company: { findFirst: vi.fn().mockResolvedValue({ id: ids.company, features: {} }) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: ids.facility, sector: 'MARITIME', slaEnabled: true }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue(options.assigned === false ? null : { id: 'assigned' }) },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: ids.device, publicKey, sessionId: ids.session, authzFingerprint: FINGERPRINT }) },
        mobileSyncBatch: batchModel,
        mobileSyncOperation: operationModel,
        mobileSyncRecoveryReceipt: {
            findFirst: vi.fn().mockImplementation(async (input: unknown) => {
                const where = record(record(input).where);
                return options.correctionIntent && where.outcome === 'CORRECTION_REQUIRED'
                    ? { id: 'correction-intent-id' }
                    : null;
            }),
        },
        activityLog: { create: audit },
    });
    db.$queryRaw = vi.fn(async (query: unknown) => {
        const queryRecord = record(query);
        const queryTextParts = queryRecord.strings;
        const queryText = Array.isArray(queryTextParts) ? queryTextParts.join(' ') : '';
        if (queryText.includes('INSERT INTO "mobile_sync_operations"')) {
            if (options.operationInsertError) throw options.operationInsertError;
            const values = Array.isArray(queryRecord.values) ? queryRecord.values : [];
            const [id, opId, batchId, companyId, facilityId, userId, deviceId, idempotencyKey, payloadHash,
                operationType, entityType, entityId, correctionForOperationId, baseVersion, batchOrder,
                dependencyText, payloadText, clientTimestamp, updatedAt] = values;
            const row: StoredOperation = {
                id, opId, batchId, companyId, facilityId, userId, deviceId, idempotencyKey, payloadHash,
                operationType, entityType, entityId, correctionForOperationId, baseVersion, batchOrder,
                dependencyIds: dependencyText, payload: payloadText, clientTimestamp, status: 'ACCEPTED',
                attemptCount: 0, availableAt: NOW, lockedAt: null, lockToken: null, processedAt: null,
                retryAfterSeconds: null, serverVersion: null, errorCode: null, errorMessage: null,
                createdAt: NOW, updatedAt,
            };
            const dbRow = { ...row, dependencyIds: String(dependencyText), payload: String(payloadText) };
            operations.push({ ...row, dependencyIds: JSON.parse(String(dependencyText)), payload: JSON.parse(String(payloadText)) });
            return [dbRow];
        }
        const sql = record(query).strings;
        const text = Array.isArray(sql) ? sql.join(' ') : '';
        if (text.includes('mobile_devices')) {
            if (options.authoritySqlError) throw options.authoritySqlError;
            return [{ id: ids.device }];
        }
        if (text.includes('facility_assignments')) return options.assigned === false ? [] : [{ id: 'assigned' }];
        if (text.includes('facilities')) return [{ id: ids.facility, sector: 'MARITIME', slaEnabled: true }];
        if (text.includes('mobile_sync_operations') && options.originalOperation) {
            return [{ id: options.originalOperation.id }];
        }
        return [];
    });
    db.$transaction = vi.fn(async (work: unknown) => {
        if (typeof work !== 'function') throw new TypeError('transaction callback required');
        return (work as (transaction: Record<string, unknown>) => Promise<unknown>)(db);
    });
    return { db: db as never, batches, operations, audit, batchModel, operationModel };
}

function workOrder(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        version: 3,
        title: `Work ${id.slice(-4)}`,
        updatedAt: NOW,
        part: null,
        checklist: [],
        ...overrides,
    };
}

function changesDatabase(options: {
    assigned?: boolean;
    company?: Record<string, unknown> | null;
    workOrders?: Array<Record<string, unknown>>;
    previousItems?: Array<Record<string, unknown>>;
    delta?: Array<Record<string, unknown>>;
} = {}) {
    const snapshots: Array<Record<string, unknown>> = [];
    const snapshotItems: Array<Record<string, unknown>> = [];
    const orders = options.workOrders ?? [workOrder(ids.workOrder)];
    const previousItems = options.previousItems ?? [];
    if (previousItems.length > 0) {
        snapshots.push({
            id: '00000000-0000-4000-8000-000000000020',
            facilityId: ids.facility,
            userId: ids.user,
            authzFingerprint: FINGERPRINT,
            watermark: 5n,
            expiresAt: new Date(NOW.getTime() + 60_000),
            createdAt: new Date(NOW.getTime() - 1_000),
        });
        snapshotItems.push(...previousItems.map((item) => ({
            snapshotId: snapshots[0].id,
            ...item,
        })));
    }
    const delta = options.delta ?? [];
    const db: Record<string, unknown> = {
        company: { findFirst: vi.fn().mockResolvedValue(options.company === undefined ? { id: ids.company, features: {} } : options.company) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: ids.facility }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue(options.assigned === false ? null : { id: 'assigned' }) },
        mobileChangeEvent: {
            aggregate: vi.fn().mockResolvedValue({ _max: { sequence: 7n } }),
            findMany: vi.fn(async (input: unknown) => {
                const take = Number(record(input).take ?? delta.length);
                return delta.slice(0, take);
            }),
        },
        workOrder: { findMany: vi.fn().mockResolvedValue(orders) },
        mobileSyncSnapshot: {
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            findFirst: vi.fn(async (input: unknown) => {
                const where = record(record(input).where);
                if (where.id) return snapshots.find((snapshot) => snapshot.id === where.id) ?? null;
                return snapshots.at(-1) ?? null;
            }),
            create: vi.fn(async (input: unknown) => {
                const row = { ...record(record(input).data), createdAt: NOW };
                snapshots.push(row);
                return row;
            }),
        },
        mobileSyncSnapshotItem: {
            createMany: vi.fn(async (input: unknown) => {
                const data = record(input).data;
                if (Array.isArray(data)) snapshotItems.push(...data as Array<Record<string, unknown>>);
                return { count: Array.isArray(data) ? data.length : 0 };
            }),
            findMany: vi.fn(async (input: unknown) => {
                const query = record(input);
                const where = record(query.where);
                if (record(query.select).entityType) {
                    return snapshotItems.filter((item) => item.snapshotId === where.snapshotId)
                        .map(({ entityType, entityId, payload }) => ({ entityType, entityId, payload }));
                }
                const lastKey = String(record(where.sortKey).gt ?? '');
                return snapshotItems
                    .filter((item) => item.snapshotId === where.snapshotId && String(item.sortKey) > lastKey)
                    .sort((left, right) => String(left.sortKey).localeCompare(String(right.sortKey)))
                    .slice(0, Number(query.take ?? snapshotItems.length));
            }),
        },
    };
    db.$transaction = vi.fn(async (work: unknown) => {
        if (typeof work !== 'function') throw new TypeError('transaction callback required');
        return (work as (transaction: Record<string, unknown>) => Promise<unknown>)(db);
    });
    return { db: db as never, snapshots, snapshotItems };
}

describe('mobile durable-sync batch acceptance', () => {
    it('persists signed fractional completion through the exact text path and returns a complete accepted receipt', async () => {
        const fixture = buildBatch();
        const operation = fixture.batch.operations[0] as MobileSyncBatchRequest['operations'][number];
        operation.operationType = 'WORK_ORDER_COMPLETION_SUBMIT';
        operation.payload = { expectedVersion: 1, actualHours: 48 / 3600, workDescription: 'Synthetic completion' };
        operation.payloadHash = computeCanonicalPayloadHash(operation.payload as never);
        operation.deviceSignature = crypto.sign(null, mobileOperationSigningBytes(operation as unknown as Record<string, unknown>), fixture.privateKey).toString('base64url');
        const state = database(fixture.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        const accepted = await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' });
        expect(state.operationModel.create).not.toHaveBeenCalled();
        expect(state.operations).toHaveLength(1);
        expect(state.operations[0]).toMatchObject({ payload: operation.payload, payloadHash: operation.payloadHash, status: 'ACCEPTED' });
        expect(accepted.operations[0]).toMatchObject({ opId: operation.opId, receiptId: state.operations[0]!.id,
            state: 'ACCEPTED', processedAt: NOW.toISOString() });
    });

    it('maps an operation INSERT raw unique violation to409 without translating unrelated authority SQL', async () => {
        const fixture = buildBatch();
        const error = { code: 'P2010', meta: { code: '23505' } };
        const state = database(fixture.publicKey, { operationInsertError: error });
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        expect(state.operations).toHaveLength(0);
        expect(state.audit).not.toHaveBeenCalled();
        const authority = database(fixture.publicKey, { authoritySqlError: error });
        const authorityService = createMobileSyncService({ tenantDb: () => authority.db, tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(authorityService.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' })).rejects.toBe(error);
        expect(authority.batchModel.create).not.toHaveBeenCalled();
        expect(authority.operations).toHaveLength(0);
    });

    it('accepts a signed successor only with exact terminal lineage and a prior correction intent', async () => {
        const originalOperationId = '00000000-0000-4000-8000-000000000030';
        const fixture = buildBatch();
        const successor = fixture.batch.operations[0] as unknown as Record<string, unknown>;
        successor.operationType = 'WORK_ORDER_START';
        successor.entityType = 'WorkOrder';
        successor.entityId = ids.workOrder;
        successor.baseVersion = '4';
        successor.correctionForOperationId = originalOperationId;
        successor.payload = { expectedVersion: 4 };
        successor.payloadHash = computeCanonicalPayloadHash(successor.payload as never);
        successor.deviceSignature = '';
        successor.deviceSignature = crypto.sign(
            null,
            mobileOperationSigningBytes(successor),
            fixture.privateKey,
        ).toString('base64url');
        const original = {
            id: 'original-row-id',
            opId: originalOperationId,
            operationType: 'WORK_ORDER_START',
            entityType: 'WorkOrder',
            entityId: ids.workOrder,
            status: 'CONFLICT',
            errorCode: 'MOBILE_VERSION_CONFLICT',
        };
        const state = database(fixture.publicKey, { originalOperation: original, correctionIntent: true });
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' }))
            .resolves.toMatchObject({ replayed: false });
        expect(state.operations[0]).toMatchObject({ correctionForOperationId: originalOperationId });

        const missingIntent = database(fixture.publicKey, { originalOperation: original, correctionIntent: false });
        const denied = createMobileSyncService({
            tenantDb: () => missingIntent.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        await expect(denied.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ code: 'MOBILE_CORRECTION_INTENT_REQUIRED' });
        expect(missingIntent.batchModel.create).not.toHaveBeenCalled();
        expect(missingIntent.operations).toHaveLength(0);
    });

    it('locks live FULL account authority before any replay, device, lease, facility or ledger access', async () => {
        const fixture = buildBatch();
        const state = database(fixture.publicKey);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(
                403,
                'MOBILE_ACCOUNT_READ_ONLY',
                'Mobile account is read only',
            ),
        );

        await expect(service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });

        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledTimes(1);
        expect(state.batchModel.findFirst).not.toHaveBeenCalled();
        expect(state.operationModel.findMany).not.toHaveBeenCalled();
        expect((state.db as unknown as { mobileDevice: { findFirst: ReturnType<typeof vi.fn> } }).mobileDevice.findFirst).not.toHaveBeenCalled();
        expect((state.db as unknown as { facility: { findFirst: ReturnType<typeof vi.fn> } }).facility.findFirst).not.toHaveBeenCalled();
        expect(state.audit).not.toHaveBeenCalled();
    });

    it.each([
        ['READ_ONLY' as const, 'MOBILE_ACCOUNT_READ_ONLY' as const],
        ['BLOCKED' as const, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' as const],
    ])('denies an exact accepted replay after the account becomes %s without receipt, audit or wake side effects', async (_mode, code) => {
        const fixture = buildBatch();
        const state = database(fixture.publicKey);
        const wakeBatch = vi.fn().mockResolvedValue(undefined);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
            wakeBatch,
        });

        await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' });
        wakeBatch.mockClear();
        state.audit.mockClear();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(
                403,
                code,
                code === 'MOBILE_ACCOUNT_READ_ONLY'
                    ? 'Mobile account is read only'
                    : 'Mobile account access is restricted',
            ),
        );

        await expect(service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code });
        expect(state.batches).toHaveLength(1);
        expect(state.batches[0]?.authzFingerprint).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(state.operations).toHaveLength(1);
        expect(state.audit).not.toHaveBeenCalled();
        expect(wakeBatch).not.toHaveBeenCalled();
    });

    it('uses database time plus the locked live principal fingerprint and fails closed for malformed authority', async () => {
        const fixture = buildBatch();
        const state = database(fixture.publicKey);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => new Date('2020-01-01T00:00:00.000Z'),
        });

        await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' });
        expect((state.db as unknown as { mobileDevice: { findFirst: ReturnType<typeof vi.fn> } }).mobileDevice.findFirst)
            .toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    companyId: ids.company,
                    userId: ids.user,
                    authzFingerprint: FINGERPRINT,
                    refreshExpiresAt: { gt: NOW },
                }),
            }));

        const malformed = database(fixture.publicKey);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(authority(
            'FULL',
            livePrincipal(UserRole.TECHNICIAN, { email: '' }),
        ));
        const malformedService = createMobileSyncService({
            tenantDb: () => malformed.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        await expect(malformedService.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' });
        expect(malformed.batches).toHaveLength(0);
    });

    it('uses the locked live role so stale admin claims cannot bypass facility assignment', async () => {
        const fixture = buildBatch();
        const state = database(fixture.publicKey, { assigned: false });
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.acceptBatch(context(UserRole.ADMIN), fixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_BATCH_SCOPE_MISMATCH' });
        expect(state.batches).toHaveLength(0);
    });

    it('binds protocol-v2 batch acceptance to the exact locked account lifecycle revision', async () => {
        const originalRevision = 'b'.repeat(64);
        const currentRevision = 'c'.repeat(64);
        const staleFixture = buildBatch(2, originalRevision);
        const staleState = database(staleFixture.publicKey);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            authority('FULL', LIVE_PRINCIPAL, NOW, currentRevision),
        );
        const staleService = createMobileSyncService({
            tenantDb: () => staleState.db,
            tokenService: staleFixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(staleService.acceptBatch(context(), staleFixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_LEASE_STALE' });
        expect((staleState.db as unknown as { mobileDevice: { findFirst: ReturnType<typeof vi.fn> } })
            .mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(staleState.batchModel.findFirst).not.toHaveBeenCalled();
        expect(staleState.audit).toHaveBeenCalledTimes(1);
        expect(staleState.audit).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                eventCode: 'MOBILE_SYNC_SECURITY_REJECTED',
                metadata: { reasonCode: 'LEASE_INVALID_OR_STALE' },
            }),
        }));

        const currentFixture = buildBatch(2, currentRevision);
        const currentState = database(currentFixture.publicKey);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            authority('FULL', LIVE_PRINCIPAL, NOW, currentRevision),
        );
        const currentService = createMobileSyncService({
            tenantDb: () => currentState.db,
            tokenService: currentFixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(currentService.acceptBatch(context(), currentFixture.batch, { ipAddress: '127.0.0.1' }))
            .resolves.toMatchObject({ batchId: ids.batch, replayed: false });
    });

    it('drains protocol-v1 only when the lease postdates every lifecycle update and stays within the known FULL boundary', async () => {
        const safeFixture = buildBatch(1);
        const safeState = database(safeFixture.publicKey);
        const safeService = createMobileSyncService({
            tenantDb: () => safeState.db,
            tokenService: safeFixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        await expect(safeService.acceptBatch(context(), safeFixture.batch, { ipAddress: '127.0.0.1' }))
            .resolves.toMatchObject({ protocolVersion: 1, replayed: false });

        for (const graphUpdatedAt of [NOW, new Date(NOW.getTime() + 500)]) {
            const sameSecondPrincipal = livePrincipal(UserRole.TECHNICIAN);
            sameSecondPrincipal.company.updatedAt = graphUpdatedAt;
            const sameSecondFixture = buildBatch(1);
            const sameSecondState = database(sameSecondFixture.publicKey);
            vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
                authority('FULL', sameSecondPrincipal, new Date(NOW.getTime() + 2_000)),
            );
            const sameSecondService = createMobileSyncService({
                tenantDb: () => sameSecondState.db,
                tokenService: sameSecondFixture.tokenService,
                cursorSecret: 'cursor-secret-at-least-32-characters',
                now: () => NOW,
            });
            await expect(sameSecondService.acceptBatch(context(), sameSecondFixture.batch, { ipAddress: '127.0.0.1' }))
                .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_LEASE_STALE' });
            expect(sameSecondState.batchModel.findFirst).not.toHaveBeenCalled();
            expect(sameSecondState.audit).toHaveBeenCalledTimes(1);
        }

        const subsecondPrincipal = livePrincipal(UserRole.TECHNICIAN);
        subsecondPrincipal.company.updatedAt = new Date(NOW.getTime() + 500);
        const nextSecondFixture = buildBatch(1, 'b'.repeat(64), new Date(NOW.getTime() + 1_000));
        const nextSecondState = database(nextSecondFixture.publicKey);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            authority('FULL', subsecondPrincipal, new Date(NOW.getTime() + 2_000)),
        );
        const nextSecondService = createMobileSyncService({
            tenantDb: () => nextSecondState.db,
            tokenService: nextSecondFixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        await expect(nextSecondService.acceptBatch(context(), nextSecondFixture.batch, { ipAddress: '127.0.0.1' }))
            .resolves.toMatchObject({ protocolVersion: 1, replayed: false });
        expect(nextSecondState.audit.mock.calls.filter(([input]) => (
            (input as { data?: { eventCode?: string } }).data?.eventCode === 'MOBILE_SYNC_SECURITY_REJECTED'
        ))).toHaveLength(0);

        const updatedPrincipal = livePrincipal(UserRole.TECHNICIAN);
        updatedPrincipal.company.updatedAt = new Date(NOW.getTime() + 1_000);
        const staleFixture = buildBatch(1);
        const staleState = database(staleFixture.publicKey);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            authority('FULL', updatedPrincipal, new Date(NOW.getTime() + 2_000)),
        );
        const staleService = createMobileSyncService({
            tenantDb: () => staleState.db,
            tokenService: staleFixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        await expect(staleService.acceptBatch(context(), staleFixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_LEASE_STALE' });
        expect(staleState.batchModel.findFirst).not.toHaveBeenCalled();
        expect(staleState.audit).toHaveBeenCalledTimes(1);

        const boundedPrincipal = livePrincipal(UserRole.TECHNICIAN);
        const fullBoundary = new Date(NOW.getTime() + 30 * 60 * 1_000);
        boundedPrincipal.company.subscriptionEndDate = fullBoundary;
        boundedPrincipal.company.subscription!.currentPeriodEnd = fullBoundary;
        const crossingFixture = buildBatch(1);
        const crossingState = database(crossingFixture.publicKey);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(
            authority('FULL', boundedPrincipal),
        );
        const crossingService = createMobileSyncService({
            tenantDb: () => crossingState.db,
            tokenService: crossingFixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        await expect(crossingService.acceptBatch(context(), crossingFixture.batch, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_LEASE_STALE' });
        expect(crossingState.batchModel.findFirst).not.toHaveBeenCalled();
        expect(crossingState.audit).toHaveBeenCalledTimes(1);
    });

    it('commits one generic security audit for tampered, expired, and scope-invalid leases before state access', async () => {
        const cases = [
            (() => {
                const fixture = buildBatch();
                const parts = fixture.batch.offlineLeaseToken.split('.');
                parts[2] = `${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
                return { fixture, batch: { ...fixture.batch, offlineLeaseToken: parts.join('.') }, code: 'MOBILE_LEASE_INVALID' };
            })(),
            (() => {
                const fixture = buildBatch(
                    2,
                    'b'.repeat(64),
                    new Date(NOW.getTime() - 7_200_000),
                    new Date(NOW.getTime() - 3_600_000),
                );
                return { fixture, batch: fixture.batch, code: 'MOBILE_LEASE_INVALID' };
            })(),
            (() => {
                const fixture = buildBatch();
                const wrongScopeToken = fixture.tokenService.issueLeaseToken({
                    companyId: ids.company,
                    userId: ids.user,
                    facilityId: '00000000-0000-4000-8000-000000000099',
                    deviceId: ids.device,
                    deviceSessionId: ids.session,
                    leaseId: '00000000-0000-4000-8000-000000000010',
                    authzVersion: FINGERPRINT,
                    protocolVersion: 2,
                    accountAccessRevision: 'b'.repeat(64),
                    expiresAtSeconds: Math.floor(NOW.getTime() / 1_000) + 3_600,
                }, Math.floor(NOW.getTime() / 1_000));
                return {
                    fixture,
                    batch: { ...fixture.batch, offlineLeaseToken: wrongScopeToken },
                    code: 'MOBILE_LEASE_STALE',
                };
            })(),
        ];

        for (const { fixture, batch, code } of cases) {
            const state = database(fixture.publicKey);
            const service = createMobileSyncService({
                tenantDb: () => state.db,
                tokenService: fixture.tokenService,
                cursorSecret: 'cursor-secret-at-least-32-characters',
                now: () => NOW,
            });
            await expect(service.acceptBatch(context(), batch, { ipAddress: '127.0.0.1' }))
                .rejects.toMatchObject({ statusCode: 403, code });
            expect(state.audit).toHaveBeenCalledTimes(1);
            expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    eventCode: 'MOBILE_SYNC_SECURITY_REJECTED',
                    metadata: { reasonCode: 'LEASE_INVALID_OR_STALE' },
                }),
            }));
            expect((state.db as unknown as { mobileDevice: { findFirst: ReturnType<typeof vi.fn> } })
                .mobileDevice.findFirst).not.toHaveBeenCalled();
            expect((state.db as unknown as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw).not.toHaveBeenCalled();
            expect(state.batchModel.findFirst).not.toHaveBeenCalled();
            expect(state.batches).toHaveLength(0);
            expect(state.operations).toHaveLength(0);
        }
    });

    it('accepts and replays a signed protocol-v1 durable batch without upgrading its receipt version', async () => {
        const fixture = buildBatch(1);
        const state = database(fixture.publicKey);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        const accepted = await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' });
        const replayed = await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1' });

        expect(accepted).toMatchObject({ protocolVersion: 1, batchId: ids.batch, replayed: false });
        expect(replayed).toMatchObject({ protocolVersion: 1, batchId: ids.batch, replayed: true });
        expect(state.batches).toHaveLength(1);
        expect(state.batches[0]?.protocolVersion).toBe(1);
    });

    it('stores the full accepted wire-batch hash and exact operation order before replay', async () => {
        const fixture = buildBatch();
        const state = database(fixture.publicKey);
        const wakeBatch = vi.fn().mockResolvedValue(undefined);
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
            wakeBatch,
        });

        const first = await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1', requestId: 'request-1' });
        const retried = await service.acceptBatch(context(), fixture.batch, { ipAddress: '127.0.0.1', requestId: 'request-2' });

        expect(first).toMatchObject({ protocolVersion: 2, batchId: ids.batch, status: 'ACCEPTED', replayed: false });
        expect(retried).toMatchObject({ batchId: ids.batch, replayed: true });
        expect(retried.operations[0].receiptId).toBe(first.operations[0].receiptId);
        expect(state.batches).toHaveLength(1);
        expect(state.operations).toHaveLength(1);
        expect(state.batches[0]?.payloadHash).toBe(computeCanonicalPayloadHash(fixture.batch as never));
        expect(state.batches[0]?.operationOrder).toEqual(fixture.batch.operations.map(({ opId }) => opId));
        expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED', companyId: ids.company, facilityId: ids.facility }),
        }));
        expect(wakeBatch).toHaveBeenCalledWith(ids.company, ids.batch);
    });

    it('never accepts a new batch under an already-issued legacy fingerprint', async () => {
        const fixture = buildBatch();
        const state = database(fixture.publicKey);
        const wakeBatch = vi.fn().mockResolvedValue(undefined);
        const legacyFingerprint = buildLegacyUserAuthorizationVersion(
            LIVE_PRINCIPAL as unknown as UserAuthorizationState,
        );
        const legacyLeaseToken = jwt.sign({
            type: 'mobile_offline_lease',
            clientType: 'MOBILE',
            companyId: ids.company,
            userId: ids.user,
            facilityId: ids.facility,
            deviceId: ids.device,
            deviceSessionId: ids.session,
            leaseId: '00000000-0000-4000-8000-000000000009',
            authzVersion: legacyFingerprint,
            accountAccessRevision: 'b'.repeat(64),
            protocolVersion: 2,
            iat: Math.floor(NOW.getTime() / 1_000) - 1,
            exp: Math.floor(NOW.getTime() / 1_000) + 3_600,
        }, 'mobile-sync-service-test-secret-that-is-long-enough', {
            algorithm: 'HS256',
            issuer: 'neryth-api',
            audience: 'neryth-mobile',
            jwtid: '00000000-0000-4000-8000-000000000098',
        });
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
            wakeBatch,
        });

        await expect(service.acceptBatch(context(), {
            ...fixture.batch,
            offlineLeaseToken: legacyLeaseToken,
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_LEASE_STALE',
        });
        expect(state.batches).toHaveLength(0);
        expect(state.operations).toHaveLength(0);
        expect(wakeBatch).not.toHaveBeenCalled();
    });

    it('rejects stale authorization assertions, unassigned facilities and payload tampering before a ledger write', async () => {
        const cases: Array<(batch: MobileSyncBatchRequest) => MobileSyncBatchRequest> = [
            (batch) => ({ ...batch, companyId: '00000000-0000-4000-8000-000000000099' }),
            (batch) => ({ ...batch, operations: [{ ...batch.operations[0], payload: { content: 'tampered' } }] }),
        ];
        for (const mutate of cases) {
            const fixture = buildBatch();
            const state = database(fixture.publicKey);
            const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
            await expect(service.acceptBatch(context(), mutate(fixture.batch), { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: expect.any(Number) });
            expect(state.batches).toHaveLength(0);
            expect(state.operations).toHaveLength(0);
        }

        const fixture = buildBatch();
        const state = database(fixture.publicKey, { assigned: false });
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(service.acceptBatch(context(), fixture.batch, { ipAddress: 'x' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_BATCH_SCOPE_MISMATCH',
        });
        expect(state.batches).toHaveLength(0);
    });

    it('normalizes a unique-key race to idempotency mismatch and fails closed for protocol ambiguity', async () => {
        const fixture = buildBatch();
        const race = database(fixture.publicKey, { failCreate: true });
        const raceService = createMobileSyncService({ tenantDb: () => race.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(raceService.acceptBatch(context(), fixture.batch, { ipAddress: 'x' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'IDEMPOTENCY_MISMATCH',
        });

        const previous = buildBatch(1);
        const state = database(previous.publicKey);
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: previous.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(service.acceptBatch(context(), { ...previous.batch, offlineLeaseToken: fixture.batch.offlineLeaseToken }, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_LEASE_STALE' });
        expect(state.batches).toHaveLength(0);
        expect(state.audit).toHaveBeenCalledTimes(1);
    });
});

describe('mobile durable-sync reads', () => {
    it.each([
        ['READ_ONLY' as const, authority('READ_ONLY')],
        ['BLOCKED' as const, authority('BLOCKED')],
    ])('returns the immutable receipt for %s accounts without waking nonterminal work', async (_mode, liveAuthority) => {
        const stored = {
            id: ids.batch,
            userId: ids.user,
            deviceId: ids.device,
            authzFingerprint: FINGERPRINT,
            protocolVersion: 1,
            status: 'PROCESSING',
            operationOrder: [ids.operation],
        };
        const operationRow = {
            id: '00000000-0000-4000-8000-000000000030',
            opId: ids.operation,
            status: 'ACCEPTED',
            serverVersion: null,
            retryAfterSeconds: null,
            errorCode: null,
            errorMessage: null,
            processedAt: null,
            createdAt: NOW,
        };
        const wakeBatch = vi.fn().mockResolvedValue(undefined);
        vi.mocked(readMobileAccountAuthority).mockResolvedValueOnce(liveAuthority);
        const fixture = buildBatch(1);
        const service = createMobileSyncService({
            tenantDb: () => ({
                mobileSyncBatch: { findFirst: vi.fn().mockResolvedValue(stored) },
                mobileSyncOperation: { findMany: vi.fn().mockResolvedValue([operationRow]) },
            }) as never,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
            wakeBatch,
        });

        await expect(service.getBatch(context(), ids.batch, 1)).resolves.toMatchObject({
            protocolVersion: 1,
            status: 'ACCEPTED',
            operations: [{ opId: ids.operation }],
        });
        expect(wakeBatch).not.toHaveBeenCalled();
    });

    it('fails closed for poll side effects when live authority lookup is unavailable', async () => {
        const stored = {
            id: ids.batch,
            userId: ids.user,
            deviceId: ids.device,
            authzFingerprint: FINGERPRINT,
            protocolVersion: 2,
            status: 'ACCEPTED',
            operationOrder: [ids.operation],
        };
        const operationRow = {
            id: '00000000-0000-4000-8000-000000000030',
            opId: ids.operation,
            status: 'ACCEPTED',
            serverVersion: null,
            retryAfterSeconds: null,
            errorCode: null,
            errorMessage: null,
            processedAt: null,
            createdAt: NOW,
        };
        const wakeBatch = vi.fn().mockResolvedValue(undefined);
        vi.mocked(readMobileAccountAuthority).mockRejectedValueOnce(new Error('authority unavailable'));
        const fixture = buildBatch();
        const service = createMobileSyncService({
            tenantDb: () => ({
                mobileSyncBatch: { findFirst: vi.fn().mockResolvedValue(stored) },
                mobileSyncOperation: { findMany: vi.fn().mockResolvedValue([operationRow]) },
            }) as never,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
            wakeBatch,
        });

        await expect(service.getBatch(context(), ids.batch, 2)).resolves.toMatchObject({ batchId: ids.batch });
        expect(wakeBatch).not.toHaveBeenCalled();
    });

    it('keeps technical change projections readable for a read-only account', async () => {
        const state = changesDatabase();
        const fixture = buildBatch();
        const readOnlyAuth = {
            ...context(),
            accountAccess: authority('READ_ONLY').accountAccess,
        };
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.getChanges(readOnlyAuth, ids.facility, { limit: 10 }))
            .resolves.toMatchObject({ changes: expect.any(Array) });
        expect(assertMobileDomainMutationAllowed).not.toHaveBeenCalled();
    });
    it('polls an ownership-scoped protocol-v1 durable batch without upgrading its receipt version', async () => {
        const stored = {
            id: ids.batch,
            userId: ids.user,
            deviceId: ids.device,
            protocolVersion: 1,
            status: 'COMPLETED',
            operationOrder: [ids.operation],
        };
        const operationRow = {
            id: '00000000-0000-4000-8000-000000000030',
            opId: ids.operation,
            status: 'REJECTED',
            serverVersion: null,
            retryAfterSeconds: null,
            errorCode: 'MOBILE_OPERATION_REJECTED',
            errorMessage: null,
            processedAt: NOW,
            createdAt: NOW,
        };
        const fixture = buildBatch(1);
        const service = createMobileSyncService({
            tenantDb: () => ({
                mobileSyncBatch: { findFirst: vi.fn().mockResolvedValue(stored) },
                mobileSyncOperation: { findMany: vi.fn().mockResolvedValue([operationRow]) },
            }) as never,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        await expect(service.getBatch(context(), ids.batch, 1)).resolves.toMatchObject({
            protocolVersion: 1,
            operations: [{ protocolVersion: 1, opId: ids.operation }],
        });
    });

    it('returns an ordered durable batch, normalizes processing and wakes incomplete work', async () => {
        const wakeBatch = vi.fn().mockRejectedValue(new Error('best-effort wake'));
        const stored = {
            id: ids.batch,
            userId: ids.user,
            deviceId: ids.device,
            authzFingerprint: FINGERPRINT,
            protocolVersion: 2,
            status: 'PROCESSING',
            operationOrder: [ids.operation],
        };
        const operationRow = {
            id: '00000000-0000-4000-8000-000000000030',
            opId: ids.operation,
            status: 'RETRYABLE',
            serverVersion: null,
            retryAfterSeconds: 9,
            errorCode: 'MOBILE_OPERATION_RETRYABLE',
            errorMessage: null,
            processedAt: null,
            createdAt: NOW,
        };
        const db = {
            mobileSyncBatch: { findFirst: vi.fn().mockResolvedValue(stored) },
            mobileSyncOperation: { findMany: vi.fn().mockResolvedValue([operationRow]) },
        };
        const fixture = buildBatch();
        const service = createMobileSyncService({
            tenantDb: () => db as never,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
            wakeBatch,
        });

        await expect(service.getBatch(context(), ids.batch, 2)).resolves.toMatchObject({
            status: 'ACCEPTED',
            operations: [{
                opId: ids.operation,
                state: 'RETRYABLE',
                retryAfterSeconds: 9,
                error: { code: 'MOBILE_OPERATION_RETRYABLE', message: 'Mobile operation could not be applied' },
            }],
        });
        expect(wakeBatch).toHaveBeenCalledWith(ids.company, ids.batch);
    });

    it('fails closed for missing batches, invalid operation order and malformed applied receipts', async () => {
        const fixture = buildBatch();
        const batchModel = { findFirst: vi.fn() };
        const operationModel = { findMany: vi.fn() };
        const service = createMobileSyncService({
            tenantDb: () => ({ mobileSyncBatch: batchModel, mobileSyncOperation: operationModel }) as never,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        batchModel.findFirst.mockResolvedValueOnce(null);
        await expect(service.getBatch(context(), ids.batch)).rejects.toMatchObject({ code: 'MOBILE_BATCH_NOT_FOUND' });

        batchModel.findFirst.mockResolvedValueOnce({ protocolVersion: 2, status: 'COMPLETED', operationOrder: [7] });
        operationModel.findMany.mockResolvedValueOnce([]);
        await expect(service.getBatch(context(), ids.batch)).rejects.toMatchObject({ code: 'MOBILE_RECEIPT_INVALID' });

        batchModel.findFirst.mockResolvedValueOnce({ protocolVersion: 2, status: 'COMPLETED', operationOrder: [ids.operation] });
        operationModel.findMany.mockResolvedValueOnce([{ id: 'receipt', opId: ids.operation, status: 'APPLIED', serverVersion: null, createdAt: NOW }]);
        await expect(service.getBatch(context(), ids.batch)).rejects.toMatchObject({ code: 'MOBILE_RECEIPT_INVALID' });
    });

    it('creates, pages and drains a signed snapshot before switching to scoped deltas', async () => {
        const secondWorkOrder = '00000000-0000-4000-8000-000000000040';
        const state = changesDatabase({
            workOrders: [
                workOrder(ids.workOrder, {
                    part: { id: '00000000-0000-4000-8000-000000000041', name: 'Pump', version: 4, runningHoursEnabled: true },
                    checklist: [{ id: '00000000-0000-4000-8000-000000000042', description: 'Inspect', isCompleted: false, sortOrder: 0 }],
                }),
                workOrder(secondWorkOrder),
            ],
            delta: [{
                sequence: 8n,
                id: '00000000-0000-4000-8000-000000000043',
                companyId: ids.company,
                facilityId: ids.facility,
                entityType: 'WorkOrder',
                entityId: ids.workOrder,
                serverVersion: '4',
                tombstone: false,
                payload: { status: 'IN_PROGRESS' },
                changedAt: NOW,
            }],
        });
        const fixture = buildBatch();
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });

        const first = await service.getChanges(context(), ids.facility, { limit: 1 });
        expect(first.changes).toHaveLength(1);
        expect(first.changes[0]).toMatchObject({ entityType: 'WorkOrder', tombstone: false });
        expect(first.changes[0].payload).toMatchObject({ snapshot: true, projection: 'ASSIGNED_WORK', assetName: 'Pump' });

        const second = await service.getChanges(context(), ids.facility, { cursor: first.nextCursor, limit: 1 });
        expect(second.changes).toHaveLength(1);
        expect(second.changes[0].entityId).toBe(secondWorkOrder);

        const delta = await service.getChanges(context(), ids.facility, { cursor: second.nextCursor, limit: 10 });
        expect(delta.changes).toEqual([expect.objectContaining({ sequence: '8', changeId: '00000000-0000-4000-8000-000000000043' })]);
    });

    it('materializes removals as tombstones and enforces facility and snapshot integrity', async () => {
        const removed = '00000000-0000-4000-8000-000000000050';
        const state = changesDatabase({
            workOrders: [],
            previousItems: [{
                entityType: 'WorkOrder',
                entityId: removed,
                sortKey: `WorkOrder:${removed}`,
                payload: { serverVersion: '9', tombstone: false },
            }],
        });
        const fixture = buildBatch();
        const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });

        const page = await service.getChanges(context(UserRole.ADMIN), ids.facility, {});
        expect(page.changes).toEqual([expect.objectContaining({ entityId: removed, tombstone: true, serverVersion: '9' })]);

        const denied = changesDatabase({ assigned: false });
        const deniedService = createMobileSyncService({ tenantDb: () => denied.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(deniedService.getChanges(context(), ids.facility, {})).rejects.toMatchObject({ code: 'MOBILE_FACILITY_NOT_FOUND' });

        state.snapshotItems[0].payload = { sequence: '7' };
        await expect(service.getChanges(context(UserRole.ADMIN), ids.facility, { cursor: page.nextCursor })).resolves.toMatchObject({ changes: expect.any(Array) });
    });

    it('rejects oversized projections and disabled My Work while allowing requester-owned work', async () => {
        const oversized = changesDatabase({
            workOrders: [workOrder(ids.workOrder, {
                checklist: Array.from({ length: 501 }, (_, index) => ({
                    id: crypto.randomUUID(), description: `Item ${index}`, isCompleted: false, sortOrder: index,
                })),
            })],
        });
        const fixture = buildBatch();
        const oversizedService = createMobileSyncService({ tenantDb: () => oversized.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(oversizedService.getChanges(context(), ids.facility, {})).rejects.toMatchObject({ code: 'MOBILE_WORK_PROJECTION_TOO_LARGE' });

        for (const [company, code] of [
            [null, 'MOBILE_ACCESS_DISABLED'],
            [{ id: ids.company, features: { mobileAccessDisabled: true } }, 'MOBILE_ACCESS_DISABLED'],
            [{ id: ids.company, features: { mobileFieldOperationsDisabled: true } }, 'MOBILE_FIELD_OPERATIONS_DISABLED'],
        ] as const) {
            const state = changesDatabase({ company });
            const service = createMobileSyncService({ tenantDb: () => state.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
            await expect(service.getMyWork(context(), ids.facility, {})).rejects.toMatchObject({ code });
        }

        const requesterState = changesDatabase();
        const requesterService = createMobileSyncService({ tenantDb: () => requesterState.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
        await expect(requesterService.getMyWork(context(UserRole.REQUESTER), ids.facility, {})).resolves.toMatchObject({ changes: expect.any(Array) });
        expect((requesterState.db as unknown as { workOrder: { findMany: ReturnType<typeof vi.fn> } }).workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ createdById: ids.user, status: { notIn: ['COMPLETED', 'CANCELLED'] } }),
        }));

        // Executors never receive unreleased DRAFT work: the app's first operation (WORK_ORDER_START) needs OPEN.
        for (const role of [UserRole.ADMIN, UserRole.TECHNICIAN]) {
            const executorState = changesDatabase();
            const executorService = createMobileSyncService({ tenantDb: () => executorState.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
            await executorService.getMyWork(context(role), ids.facility, {});
            expect((executorState.db as unknown as { workOrder: { findMany: ReturnType<typeof vi.fn> } }).workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ status: { notIn: ['DRAFT', 'COMPLETED', 'CANCELLED'] } }),
            }));
        }

        // A manager's My Work is what the app lets them execute: assigned work unless the rank manages work orders.
        for (const [rank, assigneeOnly] of [[null, true], [{ permissions: ['WORK_ORDER_MANAGE'] }, false]] as const) {
            const managerState = changesDatabase();
            const managerService = createMobileSyncService({ tenantDb: () => managerState.db, tokenService: fixture.tokenService, cursorSecret: 'cursor-secret-at-least-32-characters', now: () => NOW });
            const manager = context(UserRole.MANAGER);
            await managerService.getMyWork({ ...manager, user: { ...manager.user, rank: rank as never } }, ids.facility, {});
            const where = ((managerState.db as unknown as { workOrder: { findMany: ReturnType<typeof vi.fn> } })
                .workOrder.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
            expect('assignedToId' in where).toBe(assigneeOnly);
        }
    });

    it('reprojects incremental operation events into strict My Work payloads and truthful tombstones', async () => {
        const assignedWork = workOrder(ids.workOrder, {
            priority: 'HIGH',
            dueDate: new Date('2026-08-20T00:00:00.000Z'),
            part: {
                id: '00000000-0000-4000-8000-000000000060',
                name: 'Pump P-01',
                version: 7,
                runningHoursEnabled: true,
                currentRunningHours: 1250.5,
            },
        });
        const state = changesDatabase({ workOrders: [assignedWork] });
        const fixture = buildBatch();
        const service = createMobileSyncService({
            tenantDb: () => state.db,
            tokenService: fixture.tokenService,
            cursorSecret: 'cursor-secret-at-least-32-characters',
            now: () => NOW,
        });
        const initial = await service.getMyWork(context(), ids.facility, { limit: 50 });
        const workOrderModel = (state.db as unknown as {
            workOrder: { findMany: ReturnType<typeof vi.fn> };
        }).workOrder.findMany;
        const changeModel = (state.db as unknown as {
            mobileChangeEvent: { findMany: ReturnType<typeof vi.fn> };
        }).mobileChangeEvent.findMany;

        changeModel.mockResolvedValueOnce([{
            sequence: 13n,
            id: '00000000-0000-4000-8000-000000000061',
            companyId: ids.company,
            facilityId: ids.facility,
            entityType: 'WorkOrder',
            entityId: ids.workOrder,
            serverVersion: '4',
            tombstone: false,
            payload: { status: 'IN_PROGRESS', version: 4, actorId: ids.user },
            changedAt: NOW,
        }]);
        workOrderModel.mockResolvedValueOnce([{ ...assignedWork, version: 4 }]);
        const incremental = await service.getMyWork(context(), ids.facility, {
            cursor: initial.nextCursor,
            limit: 50,
        });
        expect(incremental.changes).toHaveLength(1);
        expect(MobileMyWorkSnapshotPayloadSchema.safeParse(incremental.changes[0].payload).success).toBe(true);
        expect(incremental.changes[0]).toMatchObject({
            entityType: 'WorkOrder',
            entityId: ids.workOrder,
            serverVersion: '4',
            tombstone: false,
        });
        expect(incremental.changes[0].payload).toMatchObject({
            priority: 'HIGH',
            dueDate: '2026-08-20T00:00:00.000Z',
            meterReading: 1250.5,
            meterUnit: 'HOURS',
        });
        expect(incremental.changes[0].payload).not.toHaveProperty('actorId');
        expect(incremental.changes[0].payload).not.toHaveProperty('status');

        changeModel.mockResolvedValueOnce([{
            sequence: 14n,
            id: '00000000-0000-4000-8000-000000000062',
            companyId: ids.company,
            facilityId: ids.facility,
            entityType: 'WorkOrder',
            entityId: ids.workOrder,
            serverVersion: '5',
            tombstone: false,
            payload: { status: 'COMPLETED', version: 5 },
            changedAt: NOW,
        }]);
        workOrderModel.mockResolvedValueOnce([]);
        const completed = await service.getMyWork(context(), ids.facility, {
            cursor: incremental.nextCursor,
            limit: 50,
        });
        expect(completed.changes).toEqual([
            expect.objectContaining({ entityId: ids.workOrder, tombstone: true, payload: {} }),
        ]);
    });
});
