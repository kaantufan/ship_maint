import { UserRole, type MobileAttachmentUpload } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type MobileAuthContext } from './mobileAuthService';
import {
    createMobileAttachmentService,
    MobileMultipartCompletionConflictError,
    type MobileAttachmentProviderReconciliation,
    type MobileMultipartInitialization,
    type MobileMultipartInitializationRecovery,
} from './mobileAttachmentService';

const ids = {
    company: '10000000-0000-4000-8000-000000000001',
    user: '10000000-0000-4000-8000-000000000002',
    device: '10000000-0000-4000-8000-000000000003',
    session: '10000000-0000-4000-8000-000000000004',
    facility: '10000000-0000-4000-8000-000000000005',
    workOrder: '10000000-0000-4000-8000-000000000006',
    part: '10000000-0000-4000-8000-000000000007',
    evidence: '10000000-0000-4000-8000-000000000008',
    attachment: '10000000-0000-4000-8000-000000000009',
    allocation: '10000000-0000-4000-8000-000000000010',
};

const clock = new Date('2026-08-13T04:00:00.000Z');
const future = new Date(clock.getTime() + 30 * 60_000);

function auth(role: UserRole = UserRole.ADMIN): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access-token',
        authzFingerprint: 'a'.repeat(64),
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        device: {
            id: ids.device,
            sessionId: ids.session,
            userId: ids.user,
            companyId: ids.company,
            platform: 'IOS',
        },
        user: {
            id: ids.user,
            companyId: ids.company,
            email: 'admin@neryth.example',
            name: 'Mobile Admin',
            role,
            rank: null,
        },
    };
}

function initRequest(overrides: Record<string, unknown> = {}) {
    return {
        protocolVersion: 2,
        schemaVersion: 1,
        clientEvidenceId: ids.evidence,
        idempotencyKey: 'evidence-upload-coverage-0008',
        facilityId: ids.facility,
        entityType: 'WorkOrder',
        entityId: ids.workOrder,
        fileName: 'engine-evidence.jpg',
        evidenceKind: 'PHOTO',
        mimeType: 'image/jpeg',
        byteSize: 128,
        sha256: 'b'.repeat(64),
        ...overrides,
    };
}

function baseRow(overrides: Partial<MobileAttachmentUpload> = {}): MobileAttachmentUpload {
    return {
        id: ids.attachment,
        companyId: ids.company,
        facilityId: ids.facility,
        userId: ids.user,
        deviceId: ids.device,
        clientEvidenceId: ids.evidence,
        initIdempotencyKey: 'evidence-upload-coverage-0008',
        initRequestHash: 'request-hash',
        clientUploadTokenHash: null,
        entityType: 'WorkOrder',
        entityId: ids.workOrder,
        fileName: 'engine-evidence.jpg',
        evidenceKind: 'PHOTO',
        declaredMimeType: 'image/jpeg',
        detectedMimeType: null,
        byteSize: 128n,
        declaredSha256: 'b'.repeat(64),
        multipartPartSize: 5 * 1024 * 1024,
        multipartPartCount: 1,
        multipartManifestHash: 'da0e700556c11c4005f0b68f7abf997c73c30f8715fa7f1f3436302fa1f93f06',
        observedSha256: null,
        objectKey: 'mobile-private/object-key',
        clientAllocationId: ids.allocation,
        providerUploadHash: null,
        providerUploadIdCiphertext: null,
        uploadExpiresAt: future,
        multipartIntentExpiresAt: future,
        state: 'STAGED',
        scannerStatus: 'UNAVAILABLE',
        quarantineReason: null,
        completedAt: null,
        finalizedObjectAt: null,
        providerLifecycle: 'ALLOCATING',
        cleanupAction: 'ABORT',
        cleanupReason: 'PROVIDER_ALLOCATION_RECOVERY',
        cleanupAttemptedAt: null,
        cleanupAttemptCount: 0,
        cleanupAvailableAt: null,
        cleanupLeaseToken: null,
        cleanupLeaseExpiresAt: null,
        completionRequestHash: null,
        completionLeaseToken: null,
        completionLeaseExpiresAt: null,
        initializationLeaseToken: null,
        initializationLeaseExpiresAt: null,
        providerAbsentConfirmedAt: null,
        storageDeletedAt: null,
        createdAt: clock,
        updatedAt: clock,
        ...overrides,
    };
}

type UpdateControl = {
    returnZeroWhen?: (data: Record<string, unknown>, call: number) => boolean;
    throwWhen?: (data: Record<string, unknown>, call: number) => boolean;
};

function createDatabase(initialRow: MobileAttachmentUpload | null = null, control: UpdateControl = {}) {
    let row = initialRow;
    let updateCall = 0;
    let findManyPages: MobileAttachmentUpload[][] = [];
    const activityCreate = vi.fn(async () => ({}));

    const updateMany = vi.fn(async (args: { data: Record<string, unknown> }) => {
        updateCall += 1;
        if (control.throwWhen?.(args.data, updateCall)) throw new Error('database update failed');
        if (control.returnZeroWhen?.(args.data, updateCall)) return { count: 0 };
        if (row) {
            const next = { ...row } as MobileAttachmentUpload & Record<string, unknown>;
            for (const [key, value] of Object.entries(args.data)) {
                if (value && typeof value === 'object' && 'increment' in value) {
                    next[key] = Number(next[key] ?? 0) + Number((value as { increment: number }).increment);
                } else {
                    next[key] = value;
                }
            }
            row = next;
        }
        return { count: 1 };
    });

    let transactionTarget: unknown;
    const transaction = vi.fn(async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => work(transactionTarget));
    const db = {
        $queryRaw: vi.fn(async () => [{ currentTime: clock }]),
        $executeRaw: vi.fn(async () => 1),
        $transaction: transaction,
        mobileAttachmentUpload: {
            findFirst: vi.fn(async () => row),
            findMany: vi.fn(async () => findManyPages.shift() ?? []),
            count: vi.fn(async () => 0),
            aggregate: vi.fn(async () => ({ _sum: { byteSize: 0n } })),
            create: vi.fn(async (args: { data: Partial<MobileAttachmentUpload> }) => {
                row = baseRow({ ...args.data, id: ids.attachment, clientAllocationId: ids.allocation });
                return row;
            }),
            updateMany,
        },
        facility: {
            findFirst: vi.fn(async () => ({ id: ids.facility, sector: 'MARITIME', slaEnabled: true })),
        },
        facilityAssignment: { findFirst: vi.fn(async () => ({ id: 'assignment' })) },
        workOrder: { findFirst: vi.fn(async () => ({ id: ids.workOrder })) },
        part: { findFirst: vi.fn(async () => ({ id: ids.part })) },
        mobileDevice: { findFirst: vi.fn(async () => ({ id: ids.device })) },
        activityLog: { create: activityCreate },
    };
    transactionTarget = db;

    return {
        db,
        activityCreate,
        updateMany,
        row: () => row,
        setRow: (value: MobileAttachmentUpload | null) => { row = value; },
        setPages: (pages: MobileAttachmentUpload[][]) => { findManyPages = pages; },
    };
}

type ProviderOptions = {
    recovery?: MobileMultipartInitializationRecovery | (() => Promise<MobileMultipartInitializationRecovery>);
    initialization?: Partial<MobileMultipartInitialization>;
    initializeError?: Error;
    completeError?: Error;
    reconciliation?: MobileAttachmentProviderReconciliation;
    abortStatus?: MobileAttachmentProviderReconciliation;
    deleteStatus?: MobileAttachmentProviderReconciliation;
};

function createProvider(options: ProviderOptions = {}) {
    const initializationFor = (input: { objectKey: string }): MobileMultipartInitialization => ({
        uploadId: 'provider-upload-id',
        expiresAt: future,
        parts: [{
            partNumber: 1,
            url: `https://uploads.neryth.test/${input.objectKey}`,
            headers: { 'content-type': 'image/jpeg' },
        }],
        ...options.initialization,
    });
    return {
        recoverInitialization: vi.fn(async (input: { objectKey: string }) => {
            if (typeof options.recovery === 'function') return options.recovery();
            if (options.recovery) return options.recovery;
            return { status: 'ABSENT' as const };
        }),
        initialize: vi.fn(async (input: { objectKey: string }) => {
            if (options.initializeError) throw options.initializeError;
            return initializationFor(input);
        }),
        complete: vi.fn(async () => {
            if (options.completeError) throw options.completeError;
            return {
                byteSize: 128,
                sha256: 'b'.repeat(64),
                detectedMimeType: 'image/jpeg',
                magicBytesVerified: true,
            };
        }),
        abort: vi.fn(async () => options.abortStatus ?? 'ABSENT' as const),
        delete: vi.fn(async () => options.deleteStatus ?? 'ABSENT' as const),
        reconcile: vi.fn(async () => options.reconciliation ?? 'ABSENT' as const),
    };
}

function createService(
    database: ReturnType<typeof createDatabase>,
    provider = createProvider(),
    overrides: Record<string, unknown> = {},
) {
    return {
        service: createMobileAttachmentService({
            tenantDb: () => database.db as never,
            secret: 'attachment-secret-at-least-32-characters',
            provider,
            scanner: { scan: vi.fn(async () => 'CLEAN' as const) },
            now: () => clock,
            allowedUploadHosts: [' UPLOADS.NERYTH.TEST. ', '', '127.0.0.1', 'localhost'],
            storageQuotaCheck: vi.fn(async () => ({
                allowed: true,
                currentBytes: 0n,
                requestedBytes: 128n,
                maxBytes: 250n * 1024n * 1024n,
            })),
            mutationAuthorityCheck: vi.fn(async () => ({} as never)),
            ...overrides,
        }),
        provider,
    };
}

async function initializeHappy(
    database: ReturnType<typeof createDatabase>,
    provider = createProvider(),
    overrides: Record<string, unknown> = {},
) {
    const fixture = createService(database, provider, overrides);
    const result = await fixture.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1', requestId: 'request-init' });
    return { ...fixture, result };
}

beforeEach(() => {
    vi.useRealTimers();
});

describe('mobile attachment lifecycle coverage', () => {
    it('initializes, completes, scans and returns an available attachment', async () => {
        const database = createDatabase();
        const scanner = { scan: vi.fn(async () => 'CLEAN' as const) };
        const fixture = createService(database, createProvider(), { scanner });

        const initialized = await fixture.service.init(auth(), initRequest(), {
            ipAddress: '127.0.0.1',
            requestId: 'request-init',
        });
        expect(initialized).toMatchObject({
            descriptor: { attachmentId: ids.attachment, state: 'UPLOADING' },
            multipartIntent: { expiresAt: future.toISOString() },
            initializationStatus: 'READY',
            retryable: false,
        });
        expect(initialized.multipartIntent?.parts[0]).toMatchObject({ partNumber: 1, headers: { 'content-type': 'image/jpeg' } });

        const completed = await fixture.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag-one' }],
        }, { ipAddress: '127.0.0.1', requestId: 'request-complete' });

        expect(completed).toEqual({
            attachmentId: ids.attachment,
            state: 'AVAILABLE',
            scannerStatus: 'CLEAN',
            available: true,
        });
        expect(scanner.scan).toHaveBeenCalledOnce();
        expect(database.activityCreate).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['MALICIOUS', 'REJECTED', 'MALWARE_DETECTED'],
        ['PENDING', 'QUARANTINED', 'SCAN_PENDING'],
        ['UNAVAILABLE', 'PENDING_SCAN', 'SCANNER_UNAVAILABLE'],
    ] as const)('maps scanner verdict %s to %s', async (verdict, expectedState, quarantineReason) => {
        const database = createDatabase();
        const scanner = { scan: vi.fn(async () => verdict) };
        const fixture = createService(database, createProvider(), { scanner });
        const initialized = await fixture.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });

        const completed = await fixture.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' });

        expect(completed.state).toBe(expectedState);
        expect(database.row()?.quarantineReason).toBe(quarantineReason);
    });

    it('rejects verified provider metadata that differs from the durable declaration and deletes it', async () => {
        const database = createDatabase();
        const provider = createProvider();
        provider.complete.mockResolvedValue({
            byteSize: 129,
            sha256: 'c'.repeat(64),
            detectedMimeType: 'application/pdf',
            magicBytesVerified: false,
        });
        const initialized = await initializeHappy(database, provider);

        const completed = await initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' });

        expect(completed).toMatchObject({ state: 'REJECTED', scannerStatus: 'NOT_RUN', available: false });
        expect(provider.delete).toHaveBeenCalledOnce();
        expect(database.row()?.storageDeletedAt).toEqual(clock);
    });

    it('supports an existing Part reservation and non-admin facility assignment', async () => {
        const database = createDatabase();
        const { service } = createService(database);

        const result = await service.init(auth(UserRole.TECHNICIAN), initRequest({
            entityType: 'Part',
            entityId: ids.part,
        }), { ipAddress: '127.0.0.1' });

        expect(result.initializationStatus).toBe('READY');
        expect(database.db.facilityAssignment.findFirst).toHaveBeenCalled();
        expect(database.db.part.findFirst).toHaveBeenCalled();
    });
});

describe('mobile attachment input, scope and quota boundaries', () => {
    it.each([
        [{}, 400, 'MOBILE_ATTACHMENT_INVALID'],
        [initRequest({ protocolVersion: 1 }), 426, 'MOBILE_ATTACHMENT_PROTOCOL_UPGRADE_REQUIRED'],
        [initRequest({ schemaVersion: 2 }), 426, 'MOBILE_SCHEMA_UNSUPPORTED'],
        [initRequest({ mimeType: 'text/plain' }), 415, 'MOBILE_ATTACHMENT_MIME_UNSUPPORTED'],
        [initRequest({ byteSize: 1024 }), 413, 'MOBILE_ATTACHMENT_TOO_LARGE'],
    ] as const)('rejects invalid init boundary %#', async (request, statusCode, code) => {
        const database = createDatabase();
        const { service } = createService(database, createProvider(), { maximumFileBytes: 512 });
        await expect(service.init(auth(), request, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ statusCode, code });
    });

    it('denies a missing assignment without revealing the facility', async () => {
        const database = createDatabase();
        database.db.facilityAssignment.findFirst.mockImplementation(async () => null as never);
        const { service } = createService(database);

        await expect(service.init(auth(UserRole.TECHNICIAN), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
    });

    it('denies requester evidence writes and missing parent entities', async () => {
        const requesterDb = createDatabase();
        const requesterService = createService(requesterDb).service;
        await expect(requesterService.init(auth(UserRole.REQUESTER), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ATTACHMENT_FORBIDDEN' });

        const missingDb = createDatabase();
        missingDb.db.workOrder.findFirst.mockImplementation(async () => null as never);
        await expect(createService(missingDb).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_ATTACHMENT_ENTITY_NOT_FOUND' });
    });

    it('enforces the per-device active reservation cap', async () => {
        const database = createDatabase();
        database.db.mobileAttachmentUpload.count.mockResolvedValue(5);
        await expect(createService(database).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 429, code: 'MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT' });
    });

    it('enforces the facility byte quota including existing durable reservations', async () => {
        const database = createDatabase();
        database.db.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 900n } });
        await expect(createService(database, createProvider(), { facilityQuotaBytes: 1000 }).service.init(
            auth(), initRequest({ byteSize: 128 }), { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 413, code: 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED' });
    });

    it('audits an idempotency identity mismatch before rejecting it', async () => {
        const database = createDatabase(baseRow({
            userId: 'different-user',
            initRequestHash: 'different-hash',
        }));
        await expect(createService(database).service.init(auth(), initRequest(), {
            ipAddress: '127.0.0.1', requestId: 'security-event',
        })).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        expect(database.activityCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ outcome: 'REJECTED', metadata: { reasonCode: 'ATTACHMENT_INIT_IDENTITY_MISMATCH' } }),
        }));
    });
});

describe('mobile attachment provider intent validation and recovery', () => {
    it.each([
        { uploadId: '' },
        { uploadId: ids.company },
        { uploadId: ids.attachment },
        { uploadId: 'x'.repeat(513) },
        { expiresAt: new Date('invalid') },
        { expiresAt: clock },
        { expiresAt: new Date(clock.getTime() + 25 * 60 * 60_000) },
        { parts: [] },
        { parts: [{ partNumber: 0, url: 'https://uploads.neryth.test/mobile-private/object-key' }] },
        { parts: [{ partNumber: 1, url: 'http://uploads.neryth.test/mobile-private/object-key' }] },
        { parts: [{ partNumber: 1, url: 'https://127.0.0.1/mobile-private/object-key' }] },
        { parts: [{ partNumber: 1, url: 'https://evil.test/mobile-private/object-key' }] },
        { parts: [{ partNumber: 1, url: 'https://uploads.neryth.test/wrong-key' }] },
        { parts: [{ partNumber: 1, url: 'not-a-url' }] },
        { parts: [{ partNumber: 1, url: 'https://uploads.neryth.test/mobile-private/object-key', headers: { authorization: 'secret' } }] },
        { parts: [{ partNumber: 1, url: 'https://uploads.neryth.test/mobile-private/object-key', headers: { 'content-type': 'text/plain' } }] },
    ])('fails closed for malformed or exfiltrating provider intent %#', async (initialization) => {
        const database = createDatabase();
        const provider = createProvider({ initialization });
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(provider.abort).toHaveBeenCalled();
    });

    it('uses an authoritatively recovered multipart allocation without creating another one', async () => {
        const database = createDatabase();
        const provider = createProvider();
        provider.recoverInitialization.mockImplementation(async (input) => ({
                status: 'FOUND',
                initialization: {
                    uploadId: 'recovered-upload-id',
                    expiresAt: future,
                    parts: [{ partNumber: 1, url: `https://uploads.neryth.test/${input.objectKey}` }],
                },
            }));
        const result = await createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });
        expect(result.initializationStatus).toBe('READY');
        expect(provider.initialize).not.toHaveBeenCalled();
    });

    it.each([
        [{ status: 'AMBIGUOUS' }, 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS'],
        [{ status: 'BROKEN' }, 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS'],
    ] as const)('rejects an ambiguous recovery response %#', async (recovery, code) => {
        const database = createDatabase();
        const provider = createProvider({ recovery: recovery as never });
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 503, code });
    });

    it('releases initialization ownership when recovery fails', async () => {
        const database = createDatabase();
        const provider = createProvider({ recovery: async () => { throw new Error('provider unavailable'); } });
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_UNAVAILABLE' });
        expect(database.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
        }));
    });

    it('aborts a provider allocation when initialization throws', async () => {
        const database = createDatabase();
        const provider = createProvider({ initializeError: new Error('initialize failed') });
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toThrow('initialize failed');
        expect(provider.abort).toHaveBeenCalled();
    });

    it('returns terminal and pending status receipts for durable idempotent replays', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        database.setRow(baseRow({ ...database.row(), state: 'AVAILABLE', scannerStatus: 'CLEAN' }));
        const terminal = await initialized.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });
        expect(terminal).toMatchObject({ initializationStatus: 'TERMINAL', retryable: false, multipartIntent: null });

        const pendingRow = baseRow({ ...database.row(), state: 'STAGED', providerLifecycle: 'ALLOCATING', storageDeletedAt: null });
        database.setRow(pendingRow);
        database.updateMany.mockResolvedValueOnce({ count: 0 });
        const pending = await initialized.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });
        expect(pending).toMatchObject({ initializationStatus: 'PENDING', retryable: true, retryAfterSeconds: 2 });
    });

    it('audits a replay mismatch found after losing initialization ownership', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        const exact = baseRow({ ...database.row(), state: 'STAGED', providerLifecycle: 'ALLOCATING' });
        const mismatch = baseRow({ ...exact, initIdempotencyKey: 'different-idempotency-key' });
        database.setRow(exact);
        database.db.mobileAttachmentUpload.findFirst
            .mockResolvedValueOnce(exact)
            .mockResolvedValueOnce(mismatch);
        database.updateMany.mockResolvedValueOnce({ count: 0 });

        await expect(initialized.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        expect(database.activityCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ metadata: { reasonCode: 'ATTACHMENT_INIT_REPLAY_MISMATCH' } }),
        }));
    });

    it('rejects provider allocation drift for an uploading durable replay', async () => {
        const database = createDatabase();
        const firstProvider = createProvider();
        const initialized = await initializeHappy(database, firstProvider);
        const drifted = createProvider();
        drifted.recoverInitialization.mockImplementation(async (input) => ({
            status: 'FOUND',
            initialization: {
                uploadId: 'different-provider-upload-id',
                expiresAt: future,
                parts: [{ partNumber: 1, url: `https://uploads.neryth.test/${input.objectKey}` }],
            },
        }));

        await expect(createService(database, drifted).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(database.activityCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ metadata: { reasonCode: 'PROVIDER_ALLOCATION_IDEMPOTENCY_MISMATCH' } }),
        }));
        expect(initialized.result.initializationStatus).toBe('READY');
    });

    it.each(['token', 'provider-id'] as const)('cleans the allocation when %s persistence loses ownership', async (failure) => {
        const database = createDatabase(null, {
            returnZeroWhen: (data) => failure === 'token'
                ? Object.prototype.hasOwnProperty.call(data, 'clientUploadTokenHash')
                    && !Object.prototype.hasOwnProperty.call(data, 'state')
                : data.state === 'UPLOADING',
        });
        const provider = createProvider();
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_ATTACHMENT_INITIALIZATION_CONFLICT' });
        expect(provider.abort).toHaveBeenCalled();
    });

    it('rechecks authorization after provider allocation and cleans on revocation', async () => {
        const database = createDatabase();
        database.db.facility.findFirst
            .mockResolvedValueOnce({ id: ids.facility, sector: 'MARITIME', slaEnabled: true })
            .mockImplementationOnce(async () => null as never);
        const provider = createProvider();
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });
        expect(provider.abort).toHaveBeenCalled();
    });

    it('fails closed when an uploading row has no authoritative provider allocation', async () => {
        const database = createDatabase();
        await initializeHappy(database);
        const provider = createProvider({ recovery: { status: 'ABSENT' } });
        await expect(createService(database, provider).service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS' });
    });

    it('recovers and removes a provider allocation that resolves after timeout', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(clock);
        const database = createDatabase();
        let resolveInitialization: ((value: MobileMultipartInitialization) => void) | undefined;
        const provider = createProvider();
        provider.initialize.mockImplementation(() => new Promise((resolve) => { resolveInitialization = resolve; }));
        const fixture = createService(database, provider, { providerCallTimeoutMs: 5, providerPipelineTimeoutMs: 20 });
        const initPromise = fixture.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });
        const rejection = expect(initPromise).rejects.toThrow('Attachment provider operation timed out');
        await vi.waitFor(() => expect(provider.initialize).toHaveBeenCalledOnce());
        await vi.advanceTimersByTimeAsync(6);
        await rejection;

        const objectKey = database.row()!.objectKey;
        resolveInitialization?.({
            uploadId: 'late-provider-upload-id',
            expiresAt: future,
            parts: [{ partNumber: 1, url: `https://uploads.neryth.test/${objectKey}` }],
        });
        await vi.runAllTimersAsync();
        await vi.waitFor(() => expect(provider.abort).toHaveBeenCalledTimes(2));
        expect(database.row()).toMatchObject({ providerLifecycle: 'ABSENT', storageDeletedAt: clock });
    });

    it('persists and cleans a late allocation against an existing rejected reservation', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(clock);
        const database = createDatabase();
        let resolveInitialization: ((value: MobileMultipartInitialization) => void) | undefined;
        const provider = createProvider();
        provider.abort.mockRejectedValueOnce(new Error('first abort failed'));
        provider.initialize.mockImplementation(() => new Promise((resolve) => { resolveInitialization = resolve; }));
        const fixture = createService(database, provider, { providerCallTimeoutMs: 5, providerPipelineTimeoutMs: 20 });
        const initPromise = fixture.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });
        const rejection = expect(initPromise).rejects.toThrow('Attachment provider operation timed out');
        await vi.waitFor(() => expect(provider.initialize).toHaveBeenCalledOnce());
        await vi.advanceTimersByTimeAsync(6);
        await rejection;
        database.setRow(baseRow({
            ...database.row(),
            state: 'REJECTED',
            providerLifecycle: 'MULTIPART',
            cleanupAction: 'ABORT',
            cleanupAvailableAt: clock,
            cleanupLeaseToken: null,
            cleanupLeaseExpiresAt: null,
            storageDeletedAt: null,
            providerAbsentConfirmedAt: null,
        }));

        const objectKey = database.row()!.objectKey;
        resolveInitialization?.({
            uploadId: 'second-late-provider-upload-id',
            expiresAt: future,
            parts: [{ partNumber: 1, url: `https://uploads.neryth.test/${objectKey}` }],
        });
        await vi.runAllTimersAsync();
        await vi.waitFor(() => expect(provider.abort).toHaveBeenCalledTimes(2));
        expect(database.row()).toMatchObject({ providerLifecycle: 'ABSENT', storageDeletedAt: clock });
    });
});

describe('mobile attachment completion conflicts and cleanup', () => {
    it('validates completion shape, attachment identity, token and durable hash', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        await expect(initialized.service.complete(auth(), ids.attachment, {}, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 400, code: 'MOBILE_ATTACHMENT_INVALID' });
        await expect(initialized.service.complete(auth(), 'different', {
            attachmentId: ids.attachment, uploadId: 'x', parts: [{ partNumber: 1, etag: 'e' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ statusCode: 400, code: 'MOBILE_ATTACHMENT_INVALID' });
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment, uploadId: 'wrong-token', parts: [{ partNumber: 1, etag: 'e' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_ATTACHMENT_NOT_FOUND' });

        database.setRow(baseRow({ ...database.row(), completionRequestHash: 'different-completion-hash' }));
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'e' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH' });
    });

    it('returns a terminal idempotent completion without calling the provider', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        database.setRow(baseRow({ ...database.row(), state: 'AVAILABLE', scannerStatus: 'CLEAN' }));
        const result = await initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'e' }],
        }, { ipAddress: '127.0.0.1' });
        expect(result).toMatchObject({ state: 'AVAILABLE', available: true });
        expect(initialized.provider.complete).not.toHaveBeenCalled();
    });

    it('cancels multipart and finalized object rows with the correct destructive provider method', async () => {
        const multipartDb = createDatabase(baseRow({ state: 'UPLOADING', providerLifecycle: 'MULTIPART' }));
        const multipart = createService(multipartDb);
        await expect(multipart.service.cancel(auth(), ids.attachment)).resolves.toEqual({
            attachmentId: ids.attachment, state: 'REJECTED', storageDeleted: true,
        });
        expect(multipart.provider.abort).toHaveBeenCalledOnce();

        const objectDb = createDatabase(baseRow({ state: 'AVAILABLE', providerLifecycle: 'OBJECT', cleanupAction: null }));
        const object = createService(objectDb);
        await object.service.cancel(auth(), ids.attachment);
        expect(object.provider.delete).toHaveBeenCalledOnce();
    });

    it('fails cancel for an unknown row or provider cleanup without proven absence', async () => {
        const missingDb = createDatabase();
        await expect(createService(missingDb).service.cancel(auth(), ids.attachment))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_ATTACHMENT_NOT_FOUND' });

        const dirtyDb = createDatabase(baseRow({ state: 'UPLOADING', providerLifecycle: 'MULTIPART' }));
        const provider = createProvider({ abortStatus: 'MULTIPART', reconciliation: 'MULTIPART' });
        await expect(createService(dirtyDb, provider).service.cancel(auth(), ids.attachment))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_CLEANUP_FAILED' });
        expect(dirtyDb.row()?.cleanupAttemptCount).toBe(1);
    });

    it('promotes a finalized object discovered during abort reconciliation and deletes it', async () => {
        const database = createDatabase(baseRow({ state: 'UPLOADING', providerLifecycle: 'MULTIPART' }));
        const provider = createProvider({ abortStatus: 'OBJECT', reconciliation: 'OBJECT', deleteStatus: 'ABSENT' });
        await expect(createService(database, provider).service.cancel(auth(), ids.attachment)).resolves.toMatchObject({ storageDeleted: true });
        expect(provider.delete).toHaveBeenCalledOnce();
        expect(database.row()).toMatchObject({ providerLifecycle: 'ABSENT', cleanupAction: 'DELETE' });
    });

    it('sweeps expired and rejected reservations with bounded pagination', async () => {
        const first = baseRow({ id: ids.attachment, state: 'UPLOADING', providerLifecycle: 'MULTIPART' });
        const second = baseRow({ id: '10000000-0000-4000-8000-000000000011', state: 'REJECTED', providerLifecycle: 'OBJECT', cleanupAction: 'DELETE' });
        const database = createDatabase(first);
        database.setPages([[first, second], []]);
        const result = await createService(database).service.cleanupExpired(ids.company, 2);
        expect(result).toEqual({ discovered: 2, cleaned: 2 });
        expect(database.db.mobileAttachmentUpload.findMany).toHaveBeenCalled();
    });

    it('aborts an expired upload before provider completion', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        database.setRow(baseRow({ ...database.row(), multipartIntentExpiresAt: new Date(clock.getTime() - 1) }));
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ statusCode: 410, code: 'MOBILE_ATTACHMENT_UPLOAD_EXPIRED' });
        expect(initialized.provider.abort).toHaveBeenCalledOnce();
    });

    it('returns the current result when another completion worker owns the lease', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        database.updateMany.mockResolvedValueOnce({ count: 0 });
        const result = await initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' });
        expect(result).toMatchObject({ state: 'UPLOADING', available: false });
        expect(initialized.provider.complete).not.toHaveBeenCalled();
    });

    it('returns safely when finalization lease is lost after the object is completed', async () => {
        const database = createDatabase();
        const initialized = await initializeHappy(database);
        database.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        const result = await initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' });
        expect(result.state).toBe('UPLOADING');
        expect(initialized.provider.complete).toHaveBeenCalledOnce();
    });

    it('maps a scanner exception to fail-closed pending scan', async () => {
        const database = createDatabase();
        const scanner = { scan: vi.fn(async () => { throw new Error('scanner offline'); }) };
        const fixture = createService(database, createProvider(), { scanner });
        const initialized = await fixture.service.init(auth(), initRequest(), { ipAddress: '127.0.0.1' });
        const result = await fixture.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' });
        expect(result).toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE' });
    });

    it('fails closed and records provider absence when completion throws before finalization', async () => {
        const database = createDatabase();
        const provider = createProvider({ completeError: new Error('complete failed'), reconciliation: 'ABSENT' });
        const initialized = await initializeHappy(database, provider);
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toThrow('complete failed');
        expect(database.row()).toMatchObject({ providerLifecycle: 'ABSENT', storageDeletedAt: clock });
    });

    it('schedules multipart cleanup when failed completion reconciliation finds an upload', async () => {
        const database = createDatabase();
        const provider = createProvider({ completeError: new Error('complete failed'), reconciliation: 'MULTIPART' });
        const initialized = await initializeHappy(database, provider);
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toThrow('complete failed');
        expect(provider.abort).toHaveBeenCalled();
        expect(database.row()?.storageDeletedAt).toEqual(clock);
    });

    it('maps provider ETag or range tampering to a bounded 409 after fail-closed cleanup', async () => {
        const database = createDatabase();
        const provider = createProvider({
            completeError: new MobileMultipartCompletionConflictError(),
            reconciliation: 'MULTIPART',
        });
        const initialized = await initializeHappy(database, provider);
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'tampered' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH',
        });
        expect(provider.abort).toHaveBeenCalled();
        expect(database.row()?.storageDeletedAt).toEqual(clock);
    });

    it('deletes an object when a post-finalization database failure occurs', async () => {
        const database = createDatabase();
        const provider = createProvider();
        const initialized = await initializeHappy(database, provider);
        database.db.$transaction
            .mockImplementationOnce(async (work: (tx: unknown) => Promise<unknown>) => work(database.db))
            .mockRejectedValueOnce(new Error('finalization transaction failed'));
        await expect(initialized.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: initialized.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toThrow('finalization transaction failed');
        expect(provider.delete).toHaveBeenCalled();
        expect(database.row()?.storageDeletedAt).toEqual(clock);
    });

    it('rejects missing or corrupted encrypted provider completion metadata', async () => {
        const missingDb = createDatabase();
        const missing = await initializeHappy(missingDb);
        missingDb.setRow(baseRow({ ...missingDb.row(), providerUploadIdCiphertext: null }));
        await expect(missing.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: missing.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH' });

        const corruptDb = createDatabase();
        const corrupt = await initializeHappy(corruptDb);
        corruptDb.setRow(baseRow({ ...corruptDb.row(), providerUploadIdCiphertext: 'invalid.ciphertext' }));
        await expect(corrupt.service.complete(auth(), ids.attachment, {
            attachmentId: ids.attachment,
            uploadId: corrupt.result.multipartIntent!.uploadId,
            parts: [{ partNumber: 1, etag: 'etag' }],
        }, { ipAddress: '127.0.0.1' })).rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_CLEANUP_INVALID' });
    });

    it('releases an expired initialization lease during tenant cleanup and skips a live one', async () => {
        const expired = baseRow({
            state: 'REJECTED',
            initializationLeaseToken: 'expired-init-lease',
            initializationLeaseExpiresAt: new Date(clock.getTime() - 1),
            cleanupAvailableAt: clock,
        });
        const expiredDb = createDatabase(expired);
        expiredDb.setPages([[expired]]);
        const expiredResult = await createService(expiredDb).service.cleanupExpired(ids.company, 1);
        expect(expiredResult).toEqual({ discovered: 1, cleaned: 1 });

        const live = baseRow({
            state: 'REJECTED',
            initializationLeaseToken: 'live-init-lease',
            initializationLeaseExpiresAt: future,
            cleanupAvailableAt: clock,
        });
        const liveDb = createDatabase(live);
        liveDb.setPages([[live]]);
        const liveResult = await createService(liveDb).service.cleanupExpired(ids.company, 1);
        expect(liveResult).toEqual({ discovered: 1, cleaned: 0 });
    });
});
