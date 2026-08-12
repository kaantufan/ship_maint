import crypto from 'crypto';
import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { MobileSyncBatchRequest } from '@neryth/shared/mobile';
import type { MobileAuthContext } from './mobileAuthService';
import { createMobileTokenService, toMobileWireAuthzVersion } from './mobileTokenService';
import { computeCanonicalPayloadHash, mobileOperationSigningBytes } from './mobileSyncProtocol';
import { createMobileSyncService } from './mobileSyncService';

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
const FINGERPRINT = 'a'.repeat(64);

type StoredBatch = Record<string, unknown>;
type StoredOperation = Record<string, unknown>;
type QueryInput = { where?: Record<string, unknown>; data?: Record<string, unknown> };

function context(role: UserRole = UserRole.TECHNICIAN): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access',
        authzFingerprint: FINGERPRINT,
        device: { id: ids.device, sessionId: ids.session, userId: ids.user, companyId: ids.company, platform: 'IOS' },
        user: { id: ids.user, companyId: ids.company, email: 'crew@example.com', name: 'Crew', role, rank: null },
    };
}

function buildBatch(protocolVersion = 2): { batch: MobileSyncBatchRequest; publicKey: string; tokenService: ReturnType<typeof createMobileTokenService> } {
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
        expiresAtSeconds: Math.floor(NOW.getTime() / 1_000) + 3_600,
    }, Math.floor(NOW.getTime() / 1_000));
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

function database(publicKey: string, options: { assigned?: boolean; failCreate?: boolean } = {}) {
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
        findMany: vi.fn(async (input: unknown) => {
            const where = record(record(input).where);
            const opIdFilter = record(where.opId).in;
            if (Array.isArray(opIdFilter)) return operations.filter((operation) => opIdFilter.includes(operation.opId));
            return operations.filter((operation) => operation.batchId === where.batchId);
        }),
        create: vi.fn(async (input: unknown) => {
            const data = record(record(input).data);
            const row: StoredOperation = { ...data, id: crypto.randomUUID(), status: 'ACCEPTED', createdAt: NOW };
            operations.push(row);
            return row;
        }),
    };
    Object.assign(db, {
        company: { findFirst: vi.fn().mockResolvedValue({ id: ids.company, features: {} }) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: ids.facility, sector: 'MARITIME', slaEnabled: true }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue(options.assigned === false ? null : { id: 'assigned' }) },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: ids.device, publicKey, sessionId: ids.session, authzFingerprint: FINGERPRINT }) },
        mobileSyncBatch: batchModel,
        mobileSyncOperation: operationModel,
        activityLog: { create: audit },
    });
    db.$transaction = vi.fn(async (work: unknown) => {
        if (typeof work !== 'function') throw new TypeError('transaction callback required');
        return (work as (transaction: Record<string, unknown>) => Promise<unknown>)(db);
    });
    return { db: db as never, batches, operations, audit, batchModel, operationModel };
}

describe('mobile durable-sync batch acceptance', () => {
    it('writes a complete signed ledger atomically and returns the original receipt on retry', async () => {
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
        expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_SYNC_BATCH_ACCEPTED', companyId: ids.company, facilityId: ids.facility }),
        }));
        expect(wakeBatch).toHaveBeenCalledWith(ids.company, ids.batch);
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
    });
});
