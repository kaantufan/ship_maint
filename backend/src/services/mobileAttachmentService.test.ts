import { Prisma, UserRole, type MobileAttachmentUpload } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import {
    createMobileAttachmentService as createMobileAttachmentServiceImpl,
    type MobileAttachmentDataClient,
    type MobileAttachmentStore,
    type MobileMalwareScanner,
    type MobileMultipartInitializationInput,
    type MobileMultipartProvider,
} from './mobileAttachmentService';

type MobileAttachmentServiceDependencies = Parameters<typeof createMobileAttachmentServiceImpl>[0];

function createMobileAttachmentService(dependencies: MobileAttachmentServiceDependencies) {
    return createMobileAttachmentServiceImpl({
        ...dependencies,
        mutationAuthorityCheck: dependencies.mutationAuthorityCheck ?? vi.fn().mockResolvedValue({}),
        storageQuotaCheck: dependencies.storageQuotaCheck ?? vi.fn().mockResolvedValue({
            allowed: true,
            currentBytes: 0n,
            requestedBytes: 0n,
            maxBytes: 1024n * 1024n * 1024n,
        }),
    });
}

const IDS = {
    company: '00000000-0000-4000-8000-000000000001',
    user: '00000000-0000-4000-8000-000000000002',
    device: '00000000-0000-4000-8000-000000000003',
    session: '00000000-0000-4000-8000-000000000004',
    facility: '00000000-0000-4000-8000-000000000005',
    entity: '00000000-0000-4000-8000-000000000006',
};
const NOW = new Date('2026-08-05T02:00:00.000Z');

function auth(): MobileAuthContext {
    return {
        claims: {} as never,
        accessToken: 'access',
        authzFingerprint: 'a'.repeat(64),
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        device: { id: IDS.device, sessionId: IDS.session, userId: IDS.user, companyId: IDS.company, platform: 'IOS' },
        user: { id: IDS.user, companyId: IDS.company, email: 'crew@example.com', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    };
}

function accountMutationDenied(code: 'MOBILE_ACCOUNT_READ_ONLY' | 'MOBILE_ACCOUNT_ACCESS_RESTRICTED'): MobileApiError {
    return new MobileApiError(
        403,
        code,
        code === 'MOBILE_ACCOUNT_READ_ONLY' ? 'Mobile account is read only' : 'Mobile account access is restricted',
    );
}

type MutableAttachment = Partial<MobileAttachmentUpload> & Record<string, unknown>;
type AttachmentUpdateManyArgs = Prisma.MobileAttachmentUploadUpdateManyArgs;
type ProviderMock = MobileMultipartProvider & {
    recoverInitialization: ReturnType<typeof vi.fn<MobileMultipartProvider['recoverInitialization']>>;
    initialize: ReturnType<typeof vi.fn<MobileMultipartProvider['initialize']>>;
    complete: ReturnType<typeof vi.fn<MobileMultipartProvider['complete']>>;
    abort: ReturnType<typeof vi.fn<MobileMultipartProvider['abort']>>;
    delete: ReturnType<typeof vi.fn<MobileMultipartProvider['delete']>>;
    reconcile: ReturnType<typeof vi.fn<MobileMultipartProvider['reconcile']>>;
    pendingInput?: MobileMultipartInitializationInput;
};

function applyData(row: MutableAttachment | null, data: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [
        key,
        value && typeof value === 'object' && 'increment' in value
            ? Number(row?.[key] ?? 0) + Number(value.increment)
            : value,
    ]));
}

function attachmentRow(overrides: MutableAttachment = {}): MobileAttachmentUpload {
    return {
        id: IDS.entity,
        companyId: IDS.company,
        facilityId: IDS.facility,
        userId: IDS.user,
        deviceId: IDS.device,
        clientEvidenceId: '00000000-0000-4000-8000-000000000007',
        initIdempotencyKey: 'evidence-upload-00000007',
        initRequestHash: 'request-hash',
        clientUploadTokenHash: null,
        entityType: 'WorkOrder',
        entityId: IDS.entity,
        fileName: 'evidence.jpg',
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
        clientAllocationId: '00000000-0000-4000-8000-000000000008',
        providerUploadHash: null,
        providerUploadIdCiphertext: null,
        uploadExpiresAt: new Date(NOW.getTime() + 900_000),
        multipartIntentExpiresAt: new Date(NOW.getTime() + 900_000),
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
        createdAt: NOW,
        updatedAt: NOW,
        ...overrides,
    };
}

function database() {
    let attachment: MutableAttachment | null = null;
    let databaseClock = NOW;
    const db = {
        company: {
            findUnique: vi.fn().mockResolvedValue({
                plan: 'basic',
                maxUsers: 10,
                maxFacilities: 5,
                features: {},
                status: 'active',
            }),
        },
        document: {
            aggregate: vi.fn().mockResolvedValue({ _sum: { fileSize: 0 } }),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: IDS.facility, sector: 'MARITIME', slaEnabled: true }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) },
        workOrder: { findFirst: vi.fn().mockResolvedValue({ id: IDS.entity, assignedToId: IDS.user }) },
        part: { findFirst: vi.fn() },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: IDS.device }) },
        mobileAttachmentUpload: {
            aggregate: vi.fn().mockResolvedValue({ _sum: { byteSize: 0n } }),
            count: vi.fn().mockResolvedValue(0),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn(async ({ data }: Prisma.MobileAttachmentUploadCreateArgs) => {
                attachment = { state: 'UPLOADING', createdAt: NOW, ...data } as MutableAttachment;
                return attachment;
            }),
            findFirst: vi.fn(async ({ where }: Prisma.MobileAttachmentUploadFindFirstArgs) => attachment
                && (where?.id === undefined || attachment.id === where.id)
                && (where?.companyId === undefined || attachment.companyId === where.companyId)
                && (where?.userId === undefined || attachment.userId === where.userId)
                && (where?.deviceId === undefined || attachment.deviceId === where.deviceId)
                && (where?.clientAllocationId === undefined || attachment.clientAllocationId === where.clientAllocationId)
                && (where?.objectKey === undefined || attachment.objectKey === where.objectKey)
                ? attachment : null),
            update: vi.fn(async ({ data }: Prisma.MobileAttachmentUploadUpdateArgs) => {
                attachment = { ...attachment, ...data } as MutableAttachment;
                return attachment;
            }),
            updateMany: vi.fn(async ({ where, data }: AttachmentUpdateManyArgs) => {
                const updateData = data as Record<string, unknown>;
                const updateWhere = where as Record<string, unknown>;
                if (!attachment) return { count: 0 };
                if (updateData.initializationLeaseToken
                    && attachment.initializationLeaseToken
                    && attachment.initializationLeaseToken !== updateData.initializationLeaseToken
                    && attachment.initializationLeaseExpiresAt instanceof Date
                    && attachment.initializationLeaseExpiresAt > NOW) return { count: 0 };
                if (updateWhere.initializationLeaseToken
                    && attachment.initializationLeaseToken !== updateWhere.initializationLeaseToken) return { count: 0 };
                if (updateData.completionLeaseToken && updateData.completionRequestHash
                    && attachment.completionLeaseToken
                    && attachment.completionLeaseExpiresAt instanceof Date
                    && attachment.completionLeaseExpiresAt > NOW) return { count: 0 };
                if (updateWhere.completionLeaseToken && attachment.completionLeaseToken !== updateWhere.completionLeaseToken) return { count: 0 };
                if (updateWhere.cleanupLeaseToken && attachment.cleanupLeaseToken !== updateWhere.cleanupLeaseToken) return { count: 0 };
                attachment = { ...attachment, ...applyData(attachment, updateData) };
                return { count: 1 };
            }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    async function runTransaction<T>(callback: (tx: typeof db) => Promise<T>): Promise<T> {
        return callback(db);
    }
    const databaseWithRuntime = Object.assign(db, {
        $queryRaw: vi.fn(async (_query: unknown) => [{ currentTime: databaseClock }]),
        $executeRaw: vi.fn().mockResolvedValue(1),
        $transaction: vi.fn(runTransaction),
    });
    const store: MobileAttachmentStore = {
        $queryRaw: async (query) => databaseWithRuntime.$queryRaw(query),
        $executeRaw: async (query) => databaseWithRuntime.$executeRaw(query),
        company: {
            findUnique: async () => null,
            findFirst: async () => null,
        },
        document: { aggregate: async () => ({ _sum: { fileSize: null } }) },
        photo: {
            aggregate: async () => ({ _sum: { fileSize: null } }),
            count: async () => 0,
        },
        storageDeletionOutbox: {
            aggregate: async () => ({ _sum: { byteSize: null } }),
            count: async () => 0,
        },
        mobileAttachmentUpload: {
            findFirst: async (args) => {
                const row = await databaseWithRuntime.mobileAttachmentUpload.findFirst(args);
                return row ? attachmentRow(row) : null;
            },
            findMany: async (args) => (await databaseWithRuntime.mobileAttachmentUpload.findMany(args)).map(attachmentRow),
            count: async (args) => databaseWithRuntime.mobileAttachmentUpload.count(args),
            aggregate: async (args) => databaseWithRuntime.mobileAttachmentUpload.aggregate(args),
            create: async (args) => attachmentRow(await databaseWithRuntime.mobileAttachmentUpload.create(args)),
            updateMany: async (args) => databaseWithRuntime.mobileAttachmentUpload.updateMany(args),
        },
        facility: { findFirst: async (args) => databaseWithRuntime.facility.findFirst(args) },
        facilityAssignment: { findFirst: async (args) => databaseWithRuntime.facilityAssignment.findFirst(args) },
        workOrder: { findFirst: async (args) => databaseWithRuntime.workOrder.findFirst(args) },
        part: { findFirst: async (args) => databaseWithRuntime.part.findFirst(args) },
        mobileDevice: { findFirst: async (args) => databaseWithRuntime.mobileDevice.findFirst(args) },
        activityLog: { create: async (args) => databaseWithRuntime.activityLog.create(args) },
    };
    const client: MobileAttachmentDataClient = {
        ...store,
        $transaction: async (callback) => {
            const outcome: { promise?: ReturnType<typeof callback> } = {};
            await databaseWithRuntime.$transaction(async () => {
                outcome.promise = callback(store);
                return outcome.promise;
            });
            if (!outcome.promise) throw new Error('attachment transaction callback was not invoked');
            return outcome.promise;
        },
    };
    return {
        db: databaseWithRuntime,
        client,
        setDatabaseClock(value: Date) { databaseClock = value; },
        get attachment() { return attachment!; },
    };
}

function provider(): ProviderMock {
    const allocations = new Map<string, {
        uploadId: string;
        expiresAt: Date;
        parts: Array<{ partNumber: number; url: string }>;
    }>();
    const mock: ProviderMock = {
        recoverInitialization: vi.fn(async (input) => {
            const initialization = allocations.get(input.allocationId);
            return initialization
                ? { status: 'FOUND' as const, initialization }
                : { status: 'ABSENT' as const };
        }),
        initialize: vi.fn(async (input) => {
            const initialization = {
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
            allocations.set(input.allocationId, initialization);
            return initialization;
        }),
        complete: vi.fn().mockResolvedValue({
            byteSize: 128,
            sha256: 'b'.repeat(64),
            detectedMimeType: 'image/jpeg',
            magicBytesVerified: true,
        }),
        abort: vi.fn().mockResolvedValue('ABSENT'),
        delete: vi.fn().mockResolvedValue('ABSENT'),
        reconcile: vi.fn().mockResolvedValue('ABSENT'),
    };
    return mock;
}

const initRequest = {
    protocolVersion: 2,
    schemaVersion: 1,
    clientEvidenceId: '00000000-0000-4000-8000-000000000007',
    idempotencyKey: 'evidence-upload-00000007',
    facilityId: IDS.facility,
    entityType: 'WorkOrder',
    entityId: IDS.entity,
    fileName: 'evidence.jpg',
    evidenceKind: 'PHOTO',
    mimeType: 'image/jpeg',
    byteSize: 128,
    sha256: 'b'.repeat(64),
};

function uploadToken(initialized: { multipartIntent: { uploadId: string } | null }): string {
    if (!initialized.multipartIntent) throw new Error('Expected a ready multipart intent');
    return initialized.multipartIntent.uploadId;
}

async function pendingScanScenario() {
    const state = database(); const multipart = provider();
    const scan = vi.fn<MobileMalwareScanner['scan']>().mockResolvedValue('UNAVAILABLE');
    const authority = vi.fn().mockResolvedValue({});
    const service = createMobileAttachmentService({
        tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters',
        provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], scanner: { scan },
        mutationAuthorityCheck: authority, now: () => NOW,
    });
    const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
    const completion = { attachmentId: initialized.descriptor.attachmentId, uploadId: uploadToken(initialized), parts: [{ partNumber: 1, etag: 'etag-1' }] };
    const first = await service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' });
    expect(first).toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false });
    return { state, multipart, scan, authority, service, completion };
}

describe('mobile private attachment workflow', () => {
    it('persists and returns the exact 5 MiB+n range manifest and rejects provider/count completion drift', async () => {
        const largeByteSize = (5 * 1024 * 1024) + 1;
        const state = database();
        const multipart = provider();
        multipart.initialize.mockImplementationOnce(async (input) => ({
            uploadId: 'opaque-large-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: input.parts.map((part) => ({
                partNumber: part.partNumber,
                url: `https://uploads.example.invalid/${input.objectKey}?partNumber=${part.partNumber}`,
                headers: {
                    'content-range': `bytes ${part.byteStart}-${part.byteEndExclusive - 1}/${input.byteSize}`,
                },
            })),
        }));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            maximumFileBytes: largeByteSize,
            facilityQuotaBytes: largeByteSize * 2,
            now: () => NOW,
        });
        const initialized = await service.init(auth(), {
            ...initRequest, byteSize: largeByteSize,
        }, { ipAddress: 'x' });
        expect(initialized.multipartIntent?.parts).toMatchObject([
            {
                partNumber: 1,
                byteStart: 0,
                byteEndExclusive: 5_242_880,
                byteLength: 5_242_880,
                headers: { 'content-range': 'bytes 0-5242879/5242881' },
            },
            {
                partNumber: 2,
                byteStart: 5_242_880,
                byteEndExclusive: 5_242_881,
                byteLength: 1,
                headers: { 'content-range': 'bytes 5242880-5242880/5242881' },
            },
        ]);
        expect(state.attachment).toMatchObject({
            evidenceKind: 'PHOTO',
            multipartPartSize: 5_242_880,
            multipartPartCount: 2,
            multipartManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH',
        });
        expect(multipart.complete).not.toHaveBeenCalled();

        const wrongCountState = database();
        const wrongCountProvider = provider();
        wrongCountProvider.initialize.mockImplementationOnce(async (input) => ({
            uploadId: 'opaque-wrong-count',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
        }));
        await expect(createMobileAttachmentService({
            tenantDb: () => wrongCountState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: wrongCountProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            maximumFileBytes: largeByteSize,
            facilityQuotaBytes: largeByteSize * 2,
            now: () => NOW,
        }).init(auth(), { ...initRequest, byteSize: largeByteSize }, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
    });

    it('refreshes only expired presigned intent material while preserving allocation and client upload identity', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const first = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const originalAttachmentId = first.descriptor.attachmentId;
        const originalClientToken = uploadToken(first);
        state.attachment.multipartIntentExpiresAt = new Date(NOW.getTime() - 1);
        const replay = await service.init(auth(), initRequest, { ipAddress: 'x' });
        expect(replay.descriptor.attachmentId).toBe(originalAttachmentId);
        expect(uploadToken(replay)).toBe(originalClientToken);
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
        expect(multipart.recoverInitialization).toHaveBeenCalledTimes(2);
        expect(state.attachment.clientAllocationId).toBeTruthy();
        expect(state.attachment.multipartIntentExpiresAt).toEqual(new Date(NOW.getTime() + 900_000));
    });

    it('replays a lost init response against one durable evidence allocation and one quota reservation', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        const first = await service.init(auth(), initRequest, { ipAddress: 'x', requestId: 'first' });
        const replay = await service.init(auth(), initRequest, { ipAddress: 'x', requestId: 'replay' });

        expect(replay).toMatchObject({
            descriptor: { attachmentId: first.descriptor.attachmentId },
            initializationStatus: 'READY',
            retryable: false,
        });
        expect(state.db.mobileAttachmentUpload.create).toHaveBeenCalledTimes(1);
        expect(state.db.mobileAttachmentUpload.count).toHaveBeenCalledTimes(1);
        expect(state.db.mobileAttachmentUpload.aggregate).toHaveBeenCalledTimes(1);
        expect(state.db.$executeRaw).toHaveBeenCalledTimes(6);
        expect(state.db.$executeRaw.mock.calls.flatMap((call) => call[0]?.values ?? []))
            .toContain(`${IDS.company}:${IDS.facility}:mobile-attachment-facility-quota`);
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
        expect(multipart.recoverInitialization).toHaveBeenCalledTimes(2);
        expect(multipart.recoverInitialization.mock.invocationCallOrder[0])
            .toBeLessThan(multipart.initialize.mock.invocationCallOrder[0]);
        expect(multipart.recoverInitialization.mock.calls[1][0]).toMatchObject({
            attachmentId: multipart.initialize.mock.calls[0][0].attachmentId,
            allocationId: multipart.initialize.mock.calls[0][0].allocationId,
            objectKey: multipart.initialize.mock.calls[0][0].objectKey,
        });
        expect(JSON.stringify(replay)).not.toMatch(/objectKey|providerUpload|credentials/i);
    });

    it('recovers a crash-window allocation before initialize even when initialize itself is non-idempotent', async () => {
        const state = database();
        const multipart = provider();
        multipart.recoverInitialization.mockResolvedValueOnce({ status: 'AMBIGUOUS' });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS' });
        expect(state.attachment).toMatchObject({ state: 'STAGED', providerLifecycle: 'ALLOCATING' });

        // Simulate a process that created the remote multipart allocation and
        // died before writing the provider handle into PostgreSQL.
        const { id: attachmentId, clientAllocationId: allocationId, objectKey } = state.attachment;
        if (typeof attachmentId !== 'string' || typeof allocationId !== 'string' || typeof objectKey !== 'string') {
            throw new Error('durable allocation fixture is incomplete');
        }
        const input: MobileMultipartInitializationInput = {
            attachmentId,
            allocationId,
            objectKey,
            mimeType: initRequest.mimeType,
            byteSize: initRequest.byteSize,
            partSize: 5 * 1024 * 1024,
            parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 128, byteLength: 128 }],
            signal: new AbortController().signal,
        };
        await multipart.initialize(input);
        multipart.initialize.mockImplementation(async () => {
            throw new Error('non-idempotent provider would create a second upload');
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .resolves.toMatchObject({ initializationStatus: 'READY' });
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
        expect(multipart.recoverInitialization).toHaveBeenLastCalledWith(expect.objectContaining({
            allocationId: state.attachment.clientAllocationId,
        }));
    });

    it('fails closed and retains the durable reservation when provider recovery is ambiguous, failing, or absent', async () => {
        const state = database();
        const multipart = provider();
        multipart.recoverInitialization.mockResolvedValue({ status: 'AMBIGUOUS' });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS' });
        expect(multipart.initialize).not.toHaveBeenCalled();
        expect(state.attachment).toMatchObject({
            state: 'STAGED',
            providerLifecycle: 'ALLOCATING',
        });
        expect(state.attachment.storageDeletedAt).toBeUndefined();

        multipart.recoverInitialization.mockRejectedValueOnce(new Error('provider lookup unavailable'));
        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_UNAVAILABLE' });
        expect(multipart.initialize).not.toHaveBeenCalled();

        Reflect.deleteProperty(multipart, 'recoverInitialization');
        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).resolves.toMatchObject({
            descriptor: { state: 'STAGED' },
            initializationStatus: 'PENDING',
            retryable: true,
        });
        expect(state.db.mobileAttachmentUpload.create).toHaveBeenCalledTimes(1);
        expect(state.attachment.storageDeletedAt).toBeUndefined();
    });

    it('returns durable PENDING to a concurrent duplicate without a second provider allocation call', async () => {
        const state = database();
        const multipart = provider();
        let releaseInitialize!: (value: {
            uploadId: string;
            expiresAt: Date;
            parts: Array<{ partNumber: number; url: string }>;
        }) => void;
        multipart.initialize.mockImplementation((input: MobileMultipartInitializationInput) => new Promise((resolve) => {
            releaseInitialize = resolve;
            multipart.pendingInput = input;
        }));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        const winner = service.init(auth(), initRequest, { ipAddress: 'x' });
        await vi.waitFor(() => expect(multipart.initialize).toHaveBeenCalledTimes(1));
        const duplicate = await service.init(auth(), initRequest, { ipAddress: 'x' });

        expect(duplicate).toMatchObject({
            descriptor: { attachmentId: state.attachment.id, state: 'STAGED' },
            multipartIntent: null,
            initializationStatus: 'PENDING',
            retryable: true,
            retryAfterSeconds: 2,
        });
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
        expect(state.db.mobileAttachmentUpload.create).toHaveBeenCalledTimes(1);
        const pendingInput = multipart.pendingInput;
        if (!pendingInput) throw new Error('provider initialization input was not captured');
        releaseInitialize({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{
                partNumber: 1,
                url: `https://uploads.example.invalid/${pendingInput.objectKey}?partNumber=1`,
            }],
        });
        await expect(winner).resolves.toMatchObject({ initializationStatus: 'READY' });
    });

    it('rejects same evidence identity with changed content or key and emits a scoped security audit', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        await service.init(auth(), initRequest, { ipAddress: 'x' });

        await expect(service.init(auth(), {
            ...initRequest,
            fileName: 'different-evidence.jpg',
        }, { ipAddress: 'x', requestId: 'mismatch' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'IDEMPOTENCY_MISMATCH',
        });
        await expect(service.init(auth(), {
            ...initRequest,
            idempotencyKey: 'different-evidence-key-0007',
        }, { ipAddress: 'x', requestId: 'mismatch-key' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'IDEMPOTENCY_MISMATCH',
        });
        state.db.facility.findFirst.mockResolvedValueOnce(null);
        await expect(service.init(auth(), {
            ...initRequest,
            facilityId: '00000000-0000-4000-8000-000000000099',
        }, { ipAddress: 'x', requestId: 'mismatch-scope' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'IDEMPOTENCY_MISMATCH',
        });
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
        expect(state.db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                eventCode: 'MOBILE_ATTACHMENT_IDEMPOTENCY_REJECTED',
                category: 'SECURITY',
                companyId: IDS.company,
                facilityId: IDS.facility,
                metadata: { reasonCode: 'ATTACHMENT_INIT_IDENTITY_MISMATCH' },
            }),
        }));
    });

    it('keeps protocol v1 parse-compatible but fails closed before provider allocation', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), {
            ...initRequest,
            protocolVersion: 1,
            clientEvidenceId: undefined,
            idempotencyKey: undefined,
        }, { ipAddress: 'x' })).rejects.toMatchObject({
            statusCode: 426,
            code: 'MOBILE_ATTACHMENT_PROTOCOL_UPGRADE_REQUIRED',
        });
        expect(multipart.initialize).not.toHaveBeenCalled();
        expect(state.db.mobileAttachmentUpload.create).not.toHaveBeenCalled();
    });

    it('creates a durable STAGED allocation before provider initialization and aborts-only when completion never finalizes', async () => {
        const state = database();
        const multipart = provider();
        const callOrder: string[] = [];
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            callOrder.push('initialize');
            expect(state.attachment).toMatchObject({ state: 'STAGED' });
            expect(input.allocationId).toEqual(expect.any(String));
            return {
                uploadId: 'opaque-upload-id',
                expiresAt: new Date(NOW.getTime() + 900_000),
                parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
        });
        multipart.complete.mockRejectedValueOnce(new Error('completion transport failed'));
        multipart.reconcile.mockResolvedValueOnce('MULTIPART');
        multipart.abort.mockImplementation(async () => { callOrder.push('abort'); return 'ABSENT'; });
        multipart.delete.mockImplementation(async () => { callOrder.push('delete'); return 'ABSENT'; });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('completion transport failed');

        expect(callOrder).toEqual(['initialize', 'abort']);
        expect(multipart.complete).toHaveBeenCalledWith(expect.objectContaining({
            uploadId: 'opaque-upload-id',
        }));
        expect(state.attachment.storageDeletedAt).toEqual(NOW);
    });

    it('durably records finalized-object phase and keeps evidence pending when scanning fails', async () => {
        const state = database();
        const multipart = provider();
        multipart.delete.mockResolvedValue('ABSENT');
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            scanner: { scan: vi.fn().mockRejectedValue(new Error('scanner unavailable')) },
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE' });

        expect(state.attachment).toMatchObject({ finalizedObjectAt: NOW, state: 'PENDING_SCAN', cleanupAction: null });
        expect(multipart.delete).not.toHaveBeenCalled();
    });

    it('retries an unavailable scan through the same completion request after upload intent expiry', async () => {
        const state = database(); const multipart = provider();
        const scan = vi.fn<MobileMalwareScanner['scan']>().mockResolvedValueOnce('UNAVAILABLE').mockResolvedValueOnce('CLEAN');
        const service = createMobileAttachmentService({
            tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters',
            provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], scanner: { scan }, now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const completion = { attachmentId: initialized.descriptor.attachmentId, uploadId: uploadToken(initialized), parts: [{ partNumber: 1, etag: 'etag-1' }] };
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false });
        state.setDatabaseClock(new Date(NOW.getTime() + 3_600_000));
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true });
        expect(scan).toHaveBeenCalledTimes(2);
        expect(multipart.complete).toHaveBeenCalledTimes(1);
        expect(multipart.delete).not.toHaveBeenCalled();
        expect(multipart.abort).not.toHaveBeenCalled();
        expect(state.attachment.finalizedObjectAt).toEqual(NOW);
    });
    it('keeps an unavailable rescan pending without republishing or deleting its object', async () => {
        const { service, completion, state, scan, multipart } = await pendingScanScenario();
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false });
        expect(scan).toHaveBeenCalledTimes(2); expect(multipart.complete).toHaveBeenCalledTimes(1);
        expect(multipart.delete).not.toHaveBeenCalled(); expect(multipart.abort).not.toHaveBeenCalled();
        expect(state.attachment).toMatchObject({ cleanupAction: null, cleanupReason: null, providerLifecycle: 'OBJECT', finalizedObjectAt: NOW });
    });
    it('rejects and cleans up when a fresh rescan reports malicious evidence', async () => {
        const { service, completion, scan, multipart, state } = await pendingScanScenario(); scan.mockResolvedValueOnce('MALICIOUS');
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'REJECTED', scannerStatus: 'MALICIOUS', available: false });
        expect(multipart.complete).toHaveBeenCalledTimes(1); expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(state.attachment.storageDeletedAt).toEqual(NOW);
    });
    it.each(['device', 'facility', 'assignment', 'entity', 'role'])('blocks pending rescan after %s authority is lost before scanner access', async (lost) => {
        const { service, completion, state, scan, multipart } = await pendingScanScenario();
        if (lost === 'device') state.db.mobileDevice.findFirst.mockResolvedValueOnce(null);
        if (lost === 'facility') state.db.facility.findFirst.mockResolvedValueOnce(null);
        if (lost === 'assignment') state.db.facilityAssignment.findFirst.mockResolvedValueOnce(null);
        if (lost === 'entity') state.db.workOrder.findFirst.mockResolvedValueOnce(null);
        const currentAuth = lost === 'role' ? { ...auth(), user: { ...auth().user, role: UserRole.VIEWER } } : auth();
        await expect(service.complete(currentAuth, completion.attachmentId, completion, { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: 404 });
        expect(scan).toHaveBeenCalledTimes(1); expect(multipart.complete).toHaveBeenCalledTimes(1); expect(multipart.delete).not.toHaveBeenCalled();
        expect(state.attachment.state).toBe('PENDING_SCAN');
    });
    it('blocks pending rescan when the live account becomes read only', async () => {
        const { service, completion, authority, state, scan, multipart } = await pendingScanScenario();
        authority.mockRejectedValueOnce(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(scan).toHaveBeenCalledTimes(1); expect(multipart.delete).not.toHaveBeenCalled(); expect(state.attachment.state).toBe('PENDING_SCAN');
    });
    it.each(['token', 'hash', 'parts', 'principal', 'device'])('rejects a changed %s on pending completion replay before scanner access', async (changed) => {
        const { service, completion, state, scan, multipart } = await pendingScanScenario();
        const request = { ...completion, ...(changed === 'token' ? { uploadId: 'wrong-upload-token' } : {}),
            parts: changed === 'hash' ? [{ partNumber: 1, etag: 'different-etag' }] : changed === 'parts' ? [{ partNumber: 2, etag: 'etag-1' }] : completion.parts };
        const currentAuth = changed === 'principal' ? { ...auth(), user: { ...auth().user, id: '00000000-0000-4000-8000-000000000099' } }
            : changed === 'device' ? { ...auth(), device: { ...auth().device, id: '00000000-0000-4000-8000-000000000099' } } : auth();
        await expect(service.complete(currentAuth, completion.attachmentId, request, { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: ['hash', 'parts'].includes(changed) ? 409 : 404 });
        expect(scan).toHaveBeenCalledTimes(1); expect(multipart.complete).toHaveBeenCalledTimes(1); expect(multipart.delete).not.toHaveBeenCalled(); expect(state.attachment.state).toBe('PENDING_SCAN');
    });
    it('shares one leased rescan among concurrent identical completions', async () => {
        const { service, completion, scan, multipart, state } = await pendingScanScenario();
        let release!: (value: 'CLEAN') => void;
        scan.mockImplementationOnce(async () => new Promise<'CLEAN'>((resolve) => { release = resolve; }));
        const first = service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' });
        await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
        expect(state.attachment).toMatchObject({ state: 'PENDING_SCAN', cleanupAction: null, cleanupReason: null, cleanupAvailableAt: null });
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'PENDING_SCAN', available: false });
        expect(scan).toHaveBeenCalledTimes(2); release('CLEAN');
        await expect(first).resolves.toMatchObject({ state: 'AVAILABLE', available: true });
        expect(multipart.complete).toHaveBeenCalledTimes(1); expect(multipart.delete).not.toHaveBeenCalled();
        expect(state.db.mobileAttachmentUpload.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
            state: 'PENDING_SCAN', providerLifecycle: 'OBJECT', scannerStatus: 'UNAVAILABLE', cleanupAction: null, cleanupLeaseToken: null,
            observedSha256: initRequest.sha256, detectedMimeType: initRequest.mimeType,
        }), data: expect.objectContaining({ completionLeaseToken: expect.any(String), completionRequestHash: expect.any(String) }) }));
    });
    it('does not let cleanup preempt the active rescan completion lease', async () => {
        const { service, completion, scan, multipart, state } = await pendingScanScenario();
        let release!: (value: 'CLEAN') => void;
        scan.mockImplementationOnce(async () => new Promise<'CLEAN'>((resolve) => { release = resolve; }));
        const first = service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' });
        await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
        const update = state.db.mobileAttachmentUpload.updateMany.getMockImplementation()!;
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async (args: AttachmentUpdateManyArgs) => {
            if (args.data.cleanupLeaseToken) {
                expect(args.where?.completionLeaseExpiresAt).toEqual({ lte: NOW }); return { count: 0 };
            }
            return update(args);
        });
        await expect(service.cancel(auth(), completion.attachmentId)).rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_CLEANUP_FAILED' });
        expect(multipart.delete).not.toHaveBeenCalled(); release('CLEAN');
        await expect(first).resolves.toMatchObject({ state: 'AVAILABLE', available: true });
    });
    it('does not rescan a cancelled attachment or revive cleaned evidence', async () => {
        const { service, completion, scan, multipart, state } = await pendingScanScenario();
        await service.cancel(auth(), completion.attachmentId); scan.mockResolvedValueOnce('CLEAN');
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'REJECTED', available: false });
        expect(scan).toHaveBeenCalledTimes(1); expect(multipart.complete).toHaveBeenCalledTimes(1); expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(state.attachment.storageDeletedAt).toEqual(NOW);
    });
    it('keeps interrupted rescanning retryable after its completion lease expires', async () => {
        const { service, completion, scan, multipart, state } = await pendingScanScenario();
        const late = new Date(NOW.getTime() + 3 * 60_000); let clock = NOW;
        const update = state.db.mobileAttachmentUpload.updateMany.getMockImplementation()!;
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async (args: AttachmentUpdateManyArgs) => {
            const leasePredicate = args.where?.completionLeaseExpiresAt;
            if (leasePredicate && typeof leasePredicate === 'object' && 'gt' in leasePredicate
                && state.attachment.completionLeaseExpiresAt instanceof Date && state.attachment.completionLeaseExpiresAt <= clock) return { count: 0 };
            if (args.data.completionLeaseToken && args.data.completionRequestHash
                && state.attachment.completionLeaseExpiresAt instanceof Date && state.attachment.completionLeaseExpiresAt <= clock) {
                expect(args.where).toMatchObject({ state: 'PENDING_SCAN', providerLifecycle: 'OBJECT', cleanupLeaseToken: null });
                expect(JSON.stringify(args.where?.AND)).toContain(clock.toISOString());
                Object.assign(state.attachment, applyData(state.attachment, args.data as Record<string, unknown>)); return { count: 1 };
            }
            return update(args);
        });
        let release!: (value: 'CLEAN') => void;
        scan.mockImplementationOnce(async () => new Promise<'CLEAN'>((resolve) => { release = resolve; }));
        const interrupted = service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' });
        await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
        expect(state.attachment).toMatchObject({ state: 'PENDING_SCAN', cleanupAction: null, cleanupAvailableAt: null });
        const oldToken = state.attachment.completionLeaseToken;
        clock = late; state.setDatabaseClock(late); release('CLEAN');
        await expect(interrupted).resolves.toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false });
        expect(state.attachment).toMatchObject({ state: 'PENDING_SCAN', cleanupAction: null, cleanupAvailableAt: null });
        scan.mockResolvedValueOnce('CLEAN');
        await expect(service.complete(auth(), completion.attachmentId, completion, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true });
        expect(scan).toHaveBeenCalledTimes(3); expect(multipart.complete).toHaveBeenCalledTimes(1); expect(multipart.delete).not.toHaveBeenCalled();
        expect(state.attachment.completionLeaseToken).not.toBe(oldToken);
    });

    it('never discovers healthy finalized attachments for background cleanup', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await service.cleanupExpired(IDS.company);

        const where = state.db.mobileAttachmentUpload.findMany.mock.calls[0][0].where;
        expect(JSON.stringify(where)).not.toContain('finalizedObjectAt');
        expect(JSON.stringify(where)).not.toMatch(/AVAILABLE|PENDING_SCAN|QUARANTINED/);
        expect(JSON.stringify(where)).toContain('cleanupAction');
    });

    it('does not preempt a live initialization owner and atomically releases an expired owner before cleanup', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        await service.init(auth(), initRequest, { ipAddress: 'x' });
        state.attachment.uploadExpiresAt = NOW;
        state.attachment.initializationLeaseToken = 'live-initialization-owner';
        state.attachment.initializationLeaseExpiresAt = new Date(NOW.getTime() + 60_000);
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([state.attachment]);

        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 0 });
        expect(multipart.abort).not.toHaveBeenCalled();

        state.attachment.initializationLeaseExpiresAt = new Date(NOW.getTime() - 1);
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([state.attachment]);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(state.attachment).toMatchObject({
            initializationLeaseToken: null,
            initializationLeaseExpiresAt: null,
            providerLifecycle: 'ABSENT',
            storageDeletedAt: NOW,
        });
    });

    it('claims completion before the provider call so a concurrent duplicate only observes durable progress', async () => {
        const state = database();
        const multipart = provider();
        let releaseProvider!: (value: {
            byteSize: number;
            sha256: string;
            detectedMimeType: string;
            magicBytesVerified: boolean;
        }) => void;
        multipart.complete.mockImplementation(() => new Promise((resolve) => {
            releaseProvider = resolve;
        }));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const request = {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        };

        const winner = service.complete(auth(), initialized.descriptor.attachmentId, request, { ipAddress: 'x' });
        await vi.waitFor(() => expect(multipart.complete).toHaveBeenCalledTimes(1));
        const loser = service.complete(auth(), initialized.descriptor.attachmentId, request, { ipAddress: 'x' });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(multipart.complete).toHaveBeenCalledTimes(1);
        await expect(loser).resolves.toMatchObject({
            attachmentId: initialized.descriptor.attachmentId,
            state: 'UPLOADING',
            available: false,
        });
        releaseProvider({
            byteSize: 128,
            sha256: 'b'.repeat(64),
            detectedMimeType: 'image/jpeg',
            magicBytesVerified: true,
        });
        await expect(winner).resolves.toMatchObject({ attachmentId: initialized.descriptor.attachmentId });
        expect(multipart.delete).not.toHaveBeenCalled();
        expect(state.db.mobileAttachmentUpload.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                state: 'UPLOADING',
                providerLifecycle: 'MULTIPART',
                multipartIntentExpiresAt: expect.objectContaining({ gt: NOW }),
                cleanupLeaseToken: null,
                AND: expect.arrayContaining([
                    expect.objectContaining({ OR: expect.arrayContaining([{ completionRequestHash: null }]) }),
                    expect.objectContaining({ OR: expect.arrayContaining([{ completionLeaseExpiresAt: null }]) }),
                ]),
            }),
            data: expect.objectContaining({
                completionLeaseToken: expect.any(String),
                completionLeaseExpiresAt: expect.any(Date),
                completionRequestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            }),
        }));
    });

    it('does not finalize, reject, or delete after losing the completion lease post-provider', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const durableUpdate = state.db.mobileAttachmentUpload.updateMany.getMockImplementation()!;
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async (args: AttachmentUpdateManyArgs) => {
            if (args.data?.completionLeaseExpiresAt && !args.data?.completionRequestHash) return { count: 0 };
            return durableUpdate(args);
        });

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'UPLOADING', available: false });

        expect(multipart.complete).toHaveBeenCalledTimes(1);
        expect(multipart.abort).not.toHaveBeenCalled();
        expect(multipart.delete).not.toHaveBeenCalled();
        expect(state.db.mobileAttachmentUpload.updateMany.mock.calls)
            .not.toContainEqual([expect.objectContaining({ data: expect.objectContaining({ state: 'REJECTED' }) })]);
    });

    it('claims a cleanup lease before every direct provider cleanup path', async () => {
        const state = database();
        const multipart = provider();
        const callOrder: string[] = [];
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async ({ data }: AttachmentUpdateManyArgs) => {
            if (data.cleanupLeaseToken) callOrder.push('claim');
            return { count: 1 };
        });
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}-invalid` }],
        }));
        multipart.abort.mockImplementation(async () => {
            callOrder.push('abort');
            return 'ABSENT';
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(callOrder[0]).toBe('claim');
        expect(callOrder).toContain('abort');
        const providerCallIndex = callOrder.indexOf('abort');
        expect(providerCallIndex).toBeGreaterThan(callOrder.indexOf('claim'));
    });

    it('atomically reclaims an expired cleanup lease while scheduling cancellation', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        state.attachment.cleanupLeaseToken = 'expired-cleanup-owner';
        state.attachment.cleanupLeaseExpiresAt = new Date(NOW.getTime() - 1);
        state.db.mobileAttachmentUpload.updateMany.mockClear();

        await expect(service.cancel(auth(), initialized.descriptor.attachmentId))
            .resolves.toMatchObject({ state: 'REJECTED', storageDeleted: true });

        const firstMutation = state.db.mobileAttachmentUpload.updateMany.mock.calls[0][0];
        expect(firstMutation.data).toMatchObject({
            state: 'REJECTED',
            cleanupAction: 'ABORT',
            cleanupLeaseToken: expect.any(String),
            cleanupLeaseExpiresAt: expect.any(Date),
        });
        expect(firstMutation.where).toMatchObject({
            cleanupLeaseToken: 'expired-cleanup-owner',
            cleanupLeaseExpiresAt: { lte: NOW },
        });
    });

    it('passes AbortSignal to cleanup operations and stops before reconcile after lease loss', async () => {
        const state = database();
        const multipart = provider();
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([{
            id: 'attachment-cleanup-lease-loss',
            clientAllocationId: 'allocation-cleanup-lease-loss',
            companyId: IDS.company,
            objectKey: `mobile-private/${'e'.repeat(64)}`,
            state: 'STAGED', providerLifecycle: 'ALLOCATING', cleanupAction: 'ABORT',
            cleanupReason: 'ALLOCATION_INITIALIZATION_PENDING', multipartIntentExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: NOW, cleanupAttemptCount: 0,
        }]);
        state.db.mobileAttachmentUpload.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        let abortSignal: AbortSignal | undefined;
        multipart.abort.mockImplementation(async (input) => {
            abortSignal = input.signal;
            return 'MULTIPART';
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 0 });
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(abortSignal).toBeInstanceOf(AbortSignal);
        expect(multipart.reconcile).not.toHaveBeenCalled();
    });

    it('renews ownership before every ABORT to reconcile to DELETE to reconcile provider call', async () => {
        const state = database();
        const multipart = provider();
        const row = {
            id: 'attachment-four-call-cleanup',
            clientAllocationId: 'allocation-four-call-cleanup',
            companyId: IDS.company,
            objectKey: `mobile-private/${'f'.repeat(64)}`,
            state: 'STAGED', providerLifecycle: 'ALLOCATING', cleanupAction: 'ABORT',
            cleanupReason: 'ALLOCATION_INITIALIZATION_PENDING', multipartIntentExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: NOW, cleanupAttemptCount: 0,
        };
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([row]);
        state.db.mobileAttachmentUpload.updateMany.mockResolvedValue({ count: 1 });
        const renewalCounts: number[] = [];
        multipart.abort.mockImplementation(async (input) => {
            expect(input.signal).toBeInstanceOf(AbortSignal);
            renewalCounts.push(state.db.mobileAttachmentUpload.updateMany.mock.calls.length);
            return 'MULTIPART';
        });
        multipart.reconcile
            .mockImplementationOnce(async (input) => {
                expect(input.signal).toBeInstanceOf(AbortSignal);
                renewalCounts.push(state.db.mobileAttachmentUpload.updateMany.mock.calls.length);
                return 'OBJECT';
            })
            .mockImplementationOnce(async (input) => {
                expect(input.signal).toBeInstanceOf(AbortSignal);
                renewalCounts.push(state.db.mobileAttachmentUpload.updateMany.mock.calls.length);
                return 'ABSENT';
            });
        multipart.delete.mockImplementation(async (input) => {
            expect(input.signal).toBeInstanceOf(AbortSignal);
            renewalCounts.push(state.db.mobileAttachmentUpload.updateMany.mock.calls.length);
            return 'OBJECT';
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(multipart.reconcile).toHaveBeenCalledTimes(2);
        expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(renewalCounts).toHaveLength(4);
        expect(renewalCounts[1]).toBeGreaterThan(renewalCounts[0]);
        expect(renewalCounts[2]).toBeGreaterThan(renewalCounts[1]);
        expect(renewalCounts[3]).toBeGreaterThan(renewalCounts[2]);
    });

    it('bounds provider initialization with AbortSignal and leaves a durable abort recovery row', async () => {
        const state = database();
        const multipart = provider();
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            expect(input.signal).toBeInstanceOf(AbortSignal);
            return new Promise<never>((_resolve, reject) => {
                input.signal.addEventListener('abort', () => reject(new Error('initialize aborted')), { once: true });
            });
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            providerCallTimeoutMs: 5,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow(/timed out|aborted/i);
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            cleanupAction: 'ABORT',
            clientAllocationId: expect.any(String),
        });
    });

    it('tombstones the durable allocation when an initialize provider ignores abort and resolves late', async () => {
        const state = database();
        const multipart = provider();
        let lateResolved = false;
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            expect(input.signal).toBeInstanceOf(AbortSignal);
            await new Promise((resolve) => setTimeout(resolve, 20));
            lateResolved = true;
            return {
                uploadId: 'late-upload-id',
                expiresAt: new Date(NOW.getTime() + 900_000),
                parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            providerCallTimeoutMs: 5,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow(/timed out/i);
        const originalCleanupToken = state.attachment.cleanupLeaseToken;
        state.attachment.cleanupLeaseToken = 'sweeper-replacement-token';
        state.attachment.cleanupLeaseExpiresAt = new Date(NOW.getTime() + 60_000);
        expect(multipart.abort).toHaveBeenCalledWith(expect.objectContaining({
            attachmentId: state.attachment.id,
            allocationId: state.attachment.clientAllocationId,
            objectKey: state.attachment.objectKey,
            signal: expect.any(AbortSignal),
        }));
        await vi.waitFor(() => {
            expect(lateResolved).toBe(true);
            expect(multipart.abort).toHaveBeenCalledTimes(2);
        });
        expect(multipart.abort).toHaveBeenLastCalledWith(expect.objectContaining({
            allocationId: state.attachment.clientAllocationId,
            uploadId: 'late-upload-id',
            signal: expect.any(AbortSignal),
        }));
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            providerLifecycle: 'ABSENT',
            storageDeletedAt: NOW,
        });
        expect(originalCleanupToken).not.toBe('sweeper-replacement-token');
        expect(state.attachment.cleanupLeaseToken).toBe('sweeper-replacement-token');
        expect(state.attachment.providerUploadIdCiphertext).toEqual(expect.any(String));
        expect(state.db.mobileAttachmentUpload.updateMany.mock.calls)
            .toContainEqual([expect.objectContaining({ data: expect.objectContaining({ cleanupReason: 'LATE_INITIALIZATION_RECOVERY' }) })]);
    });

    it('cleans a token-changed late initialize result after replay cleanup already proved ABSENT', async () => {
        const state = database();
        const multipart = provider();
        multipart.recoverInitialization
            .mockResolvedValueOnce({ status: 'AMBIGUOUS' })
            .mockResolvedValueOnce({ status: 'ABSENT' });
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return {
                uploadId: 'late-replay-token-changed',
                expiresAt: new Date(NOW.getTime() + 900_000),
                parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
        });
        multipart.abort.mockResolvedValue('ABSENT');
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            providerCallTimeoutMs: 5,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS' });
        expect(state.attachment).toMatchObject({ state: 'STAGED', providerLifecycle: 'ALLOCATING' });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow(/timed out/i);
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            providerLifecycle: 'ABSENT',
            storageDeletedAt: NOW,
        });
        await vi.waitFor(() => expect(multipart.abort).toHaveBeenCalledTimes(2));
        expect(multipart.abort).toHaveBeenLastCalledWith(expect.objectContaining({
            allocationId: state.attachment.clientAllocationId,
            uploadId: 'late-replay-token-changed',
        }));
        expect(state.attachment.providerUploadIdCiphertext).toEqual(expect.any(String));
    });

    it('reopens quota before late cleanup and persists retry when compensation fails', async () => {
        const state = database();
        const multipart = provider();
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return {
                uploadId: 'late-retry-upload-id',
                expiresAt: new Date(NOW.getTime() + 900_000),
                parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
        });
        multipart.abort
            .mockResolvedValueOnce('ABSENT')
            .mockImplementationOnce(async () => {
                expect(state.attachment).toMatchObject({
                    providerLifecycle: 'MULTIPART',
                    storageDeletedAt: null,
                    providerAbsentConfirmedAt: null,
                    cleanupReason: 'LATE_INITIALIZATION_RECOVERY',
                });
                throw new Error('late abort transport failed');
            });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            providerCallTimeoutMs: 5,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow(/timed out/i);
        await vi.waitFor(() => expect(multipart.abort).toHaveBeenCalledTimes(2));

        expect(multipart.abort).toHaveBeenCalledTimes(2);
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            providerLifecycle: 'MULTIPART',
            storageDeletedAt: null,
            providerAbsentConfirmedAt: null,
            cleanupAction: 'ABORT',
            cleanupReason: 'MULTIPART_ABORT_RETRY',
            cleanupAvailableAt: expect.any(Date),
            providerUploadIdCiphertext: expect.any(String),
        });
    });

    it('does not preempt a concurrent cleanup owner for a late provider result', async () => {
        const state = database();
        const multipart = provider();
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return {
                uploadId: 'late-concurrent-upload-id',
                expiresAt: new Date(NOW.getTime() + 900_000),
                parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
        });
        multipart.abort
            .mockRejectedValueOnce(new Error('initial cleanup transport failed'))
            .mockResolvedValueOnce('ABSENT');
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            providerCallTimeoutMs: 5,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow(/timed out/i);
        state.attachment.cleanupLeaseToken = 'concurrent-sweeper-token';
        state.attachment.cleanupLeaseExpiresAt = new Date(NOW.getTime() + 60_000);
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(state.attachment).toMatchObject({
            providerLifecycle: 'ALLOCATING',
        });
        expect(state.attachment.storageDeletedAt).toBeUndefined();
        expect(state.attachment.providerUploadIdCiphertext).toBeUndefined();
        expect(state.attachment.cleanupLeaseToken).toBe('concurrent-sweeper-token');
    });

    it('claims an expired cleanup lease normally before persisting a late provider handle', async () => {
        const state = database();
        const multipart = provider();
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return {
                uploadId: 'late-expired-upload-id',
                expiresAt: new Date(NOW.getTime() + 900_000),
                parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
            };
        });
        multipart.abort
            .mockRejectedValueOnce(new Error('initial cleanup transport failed'))
            .mockResolvedValueOnce('ABSENT');
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            providerCallTimeoutMs: 5,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow(/timed out/i);
        const expiredToken = state.attachment.cleanupLeaseToken;
        state.attachment.cleanupLeaseExpiresAt = new Date(NOW.getTime() - 1);
        state.attachment.cleanupAvailableAt = NOW;
        await vi.waitFor(() => expect(multipart.abort).toHaveBeenCalledTimes(2));

        expect(multipart.abort).toHaveBeenLastCalledWith(expect.objectContaining({
            allocationId: state.attachment.clientAllocationId,
            uploadId: 'late-expired-upload-id',
            signal: expect.any(AbortSignal),
        }));
        expect(state.attachment).toMatchObject({
            providerLifecycle: 'ABSENT',
            storageDeletedAt: NOW,
            providerUploadIdCiphertext: expect.any(String),
        });
        expect(state.attachment.cleanupLeaseToken).not.toBe(expiredToken);
    });

    it('bounds malware scanning and safely publishes a PENDING_SCAN row without deleting evidence', async () => {
        const state = database();
        const multipart = provider();
        const scanner: MobileMalwareScanner = {
            scan: vi.fn(async (input) => {
                expect(input.signal).toBeInstanceOf(AbortSignal);
                await new Promise((_resolve, reject) => {
                    input.signal.addEventListener('abort', () => reject(new Error('scan aborted')), { once: true });
                });
                return 'UNAVAILABLE' as const;
            }),
        };
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            scanner,
            now: () => NOW,
            scannerCallTimeoutMs: 5,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).resolves.toEqual({
            attachmentId: initialized.descriptor.attachmentId,
            state: 'PENDING_SCAN',
            scannerStatus: 'UNAVAILABLE',
            available: false,
        });
        expect(multipart.delete).not.toHaveBeenCalled();
        expect(state.attachment).toMatchObject({ state: 'PENDING_SCAN', cleanupAction: null });
    });

    it('uses post-provider database time for the cleanup fence and refuses a lost lease mutation', async () => {
        const state = database();
        const multipart = provider();
        let clock = NOW;
        const late = new Date(NOW.getTime() + 61_000);
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([{
            id: 'attachment-slow-provider',
            clientAllocationId: 'allocation-slow-provider',
            companyId: IDS.company,
            objectKey: `mobile-private/${'d'.repeat(64)}`,
            state: 'STAGED',
            providerLifecycle: 'ALLOCATING',
            cleanupAction: 'ABORT',
            cleanupReason: 'ALLOCATION_INITIALIZATION_PENDING',
            multipartIntentExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: NOW,
            cleanupAttemptCount: 0,
        }]);
        state.db.mobileAttachmentUpload.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        multipart.abort.mockImplementation(async () => {
            clock = late;
            state.setDatabaseClock(late);
            return 'ABSENT';
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
        });

        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 0 });
        const postProviderWrite = state.db.mobileAttachmentUpload.updateMany.mock.calls[2][0];
        expect(postProviderWrite.where).toMatchObject({
            cleanupLeaseExpiresAt: { gt: late },
            cleanupLeaseToken: expect.any(String),
        });
    });

    it('deletes when provider completion succeeds but the finalized ledger write fails', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const durableUpdate = state.db.mobileAttachmentUpload.updateMany.getMockImplementation()!;
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async (args: AttachmentUpdateManyArgs) => {
            if (args.data?.state === 'UPLOADED') throw new Error('finalized ledger unavailable');
            return durableUpdate(args);
        });

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('finalized ledger unavailable');

        expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(multipart.abort).not.toHaveBeenCalled();
    });

    it('keeps the explicit ABORT action after a pre-finalization abort failure', async () => {
        const state = database();
        const multipart = provider();
        multipart.complete.mockRejectedValueOnce(new Error('complete failed before finalization'));
        multipart.reconcile.mockResolvedValueOnce('MULTIPART');
        multipart.abort.mockRejectedValueOnce(new Error('abort unavailable'));
        let clock = NOW;
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('complete failed before finalization');
        expect(state.attachment).toMatchObject({ cleanupAction: 'ABORT' });

        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([state.attachment]);
        clock = new Date(NOW.getTime() + 1_001);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledTimes(2);
        expect(multipart.delete).not.toHaveBeenCalled();
    });

    it('monotonically promotes an authoritative OBJECT reconciliation to DELETE retries', async () => {
        const state = database();
        const multipart = provider();
        multipart.initialize.mockImplementation(async (input: MobileMultipartInitializationInput) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}-invalid` }],
        }));
        multipart.abort.mockResolvedValueOnce('OBJECT');
        multipart.reconcile.mockResolvedValueOnce('OBJECT');
        multipart.delete.mockRejectedValueOnce(new Error('delete unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            providerLifecycle: 'OBJECT',
            cleanupAction: 'DELETE',
            cleanupReason: 'FINALIZED_OBJECT_DELETE_RETRY',
        });

        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([state.attachment]);
        multipart.delete.mockResolvedValueOnce('ABSENT');
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(multipart.delete).toHaveBeenCalledTimes(2);
    });

    it('fences every post-provider cleanup mutation with the claimed lease token', async () => {
        const state = database();
        const multipart = provider();
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([{
            id: 'attachment-stale-lease',
            clientAllocationId: 'allocation-stale-lease',
            companyId: IDS.company,
            objectKey: `mobile-private/${'a'.repeat(64)}`,
            state: 'STAGED',
            providerLifecycle: 'ALLOCATING',
            cleanupAction: 'ABORT',
            multipartIntentExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: NOW,
            cleanupAttemptCount: 0,
        }]);
        state.db.mobileAttachmentUpload.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 0 });
        const leaseToken = state.db.mobileAttachmentUpload.updateMany.mock.calls[0][0].data.cleanupLeaseToken;
        for (const [postProviderMutation] of state.db.mobileAttachmentUpload.updateMany.mock.calls.slice(1)) {
            expect(postProviderMutation.where).toMatchObject({ cleanupLeaseToken: leaseToken });
        }
    });

    it('enforces the five active principal/device reservations before calling the provider', async () => {
        const state = database();
        state.db.mobileAttachmentUpload.count.mockResolvedValue(5);
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 429, code: 'MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT' });
        expect(multipart.initialize).not.toHaveBeenCalled();
    });

    it('claims cleanup rows and keyset-traverses beyond 100 without early failures starving later allocations', async () => {
        const state = database();
        const multipart = provider();
        const rows = Array.from({ length: 101 }, (_, index) => ({
            id: `attachment-${String(index).padStart(3, '0')}`,
            clientAllocationId: `allocation-${index}`,
            companyId: IDS.company,
            objectKey: `mobile-private/${String(index).padStart(64, '0')}`,
            state: 'STAGED', providerLifecycle: 'ALLOCATING', cleanupAction: 'ABORT',
            cleanupReason: 'ALLOCATION_INITIALIZATION_PENDING', multipartIntentExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: new Date(NOW.getTime() + index), cleanupAttemptCount: 0,
            ...(index === 0 ? { cleanupLeaseExpiresAt: new Date(NOW.getTime() - 1) } : {}),
        }));
        state.db.mobileAttachmentUpload.findMany
            .mockResolvedValueOnce(rows.slice(0, 100))
            .mockResolvedValueOnce(rows.slice(100));
        state.db.mobileAttachmentUpload.updateMany.mockResolvedValue({ count: 1 });
        multipart.abort.mockRejectedValueOnce(new Error('first abort unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.cleanupExpired(IDS.company, 150)).resolves.toEqual({ discovered: 101, cleaned: 100 });
        expect(state.db.mobileAttachmentUpload.findMany).toHaveBeenCalledTimes(2);
        expect(multipart.abort).toHaveBeenCalledTimes(101);
        expect(state.db.mobileAttachmentUpload.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: IDS.company,
                cleanupAction: 'ABORT',
                state: 'STAGED',
                multipartIntentExpiresAt: expect.objectContaining({ lte: NOW }),
                cleanupAvailableAt: null,
            }),
            data: expect.objectContaining({ cleanupLeaseToken: expect.any(String), cleanupLeaseExpiresAt: expect.any(Date) }),
        }));
        expect(state.db.mobileAttachmentUpload.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ cleanupLeaseToken: expect.any(String) }),
            data: expect.objectContaining({ cleanupAvailableAt: expect.any(Date), cleanupAction: 'ABORT' }),
        }));
    });

    it('keeps a STAGED allocation recoverable when provider-id persistence and immediate abort both fail', async () => {
        const state = database();
        const multipart = provider();
        const updateAttachment = state.db.mobileAttachmentUpload.updateMany.getMockImplementation();
        if (!updateAttachment) throw new Error('attachment update fixture is unavailable');
        state.db.mobileAttachmentUpload.updateMany
            .mockImplementationOnce(updateAttachment)
            .mockRejectedValueOnce(new Error('ledger write unavailable'));
        multipart.abort.mockRejectedValueOnce(new Error('provider abort unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' })).rejects.toThrow('ledger write unavailable');
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            providerLifecycle: 'ALLOCATING',
            cleanupAction: 'ABORT',
            clientAllocationId: expect.any(String),
        });
        state.db.mobileAttachmentUpload.findMany.mockResolvedValueOnce([state.attachment]);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenLastCalledWith(expect.objectContaining({
            allocationId: state.attachment.clientAllocationId,
        }));
        expect(state.attachment.storageDeletedAt).toEqual(NOW);
    });

    it('returns only an opaque ID and private multipart intent without bucket/key/credentials', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({ tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters', provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], now: () => NOW });
        const result = await service.init(auth(), initRequest, { ipAddress: 'x' });
        expect(result.descriptor).toMatchObject({ attachmentId: expect.any(String), state: 'UPLOADING', sha256: 'b'.repeat(64) });
        expect(result.multipartIntent).toEqual({
            uploadId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
            expiresAt: '2026-08-05T02:15:00.000Z',
            parts: [{
                partNumber: 1,
                byteStart: 0,
                byteEndExclusive: 128,
                byteLength: 128,
                url: expect.stringMatching(/^https:\/\/uploads\.example\.invalid\/mobile-private\/[a-f0-9]{64}\?partNumber=1$/),
            }],
        });
        expect(uploadToken(result)).not.toBe('opaque-upload-id');
        expect(JSON.stringify(result)).not.toMatch(/bucket|objectKey|credentials/i);
        expect(state.attachment.objectKey).toMatch(/^mobile-private\/[a-f0-9]{64}$/);
        expect(state.attachment.objectKey).not.toContain(IDS.company);
        expect(state.attachment.objectKey).not.toContain(result.descriptor.attachmentId);
        expect(state.attachment.providerUploadIdCiphertext).not.toContain('opaque-upload-id');
        expect(state.attachment.clientUploadTokenHash).toMatch(/^[a-f0-9]{64}$/);
        expect(state.attachment.clientUploadTokenHash).not.toContain(uploadToken(result));
        expect(state.attachment.uploadExpiresAt).toEqual(new Date('2026-08-05T02:15:00.000Z'));
    });

    it('fails closed when no private provider exists or quota is exceeded', async () => {
        const state = database();
        const unavailable = createMobileAttachmentService({ tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters', now: () => NOW });
        await expect(unavailable.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE' });

        state.db.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 250n } });
        const quota = createMobileAttachmentService({ tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters', provider: provider(), allowedUploadHosts: ['uploads.example.invalid'], facilityQuotaBytes: 300, now: () => NOW });
        await expect(quota.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 413, code: 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED' });
        expect(state.db.mobileAttachmentUpload.aggregate).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ storageDeletedAt: null }),
        }));
    });

    it('rejects a mobile reservation that would exceed tenant subscription storage', async () => {
        const state = database();
        state.db.company.findUnique.mockResolvedValue({
            plan: 'evaluation',
            maxUsers: 2,
            maxFacilities: 1,
            features: {},
            status: 'trial',
        });
        state.db.mobileAttachmentUpload.aggregate.mockResolvedValue({
            _sum: { byteSize: 249n * 1024n * 1024n },
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: provider(),
            allowedUploadHosts: ['uploads.example.invalid'],
            facilityQuotaBytes: 1024 * 1024 * 1024,
            storageQuotaCheck: vi.fn().mockResolvedValue({
                allowed: false,
                currentBytes: 249n * 1024n * 1024n,
                requestedBytes: 2n * 1024n * 1024n,
                maxBytes: 250n * 1024n * 1024n,
            }),
            now: () => NOW,
        });

        await expect(service.init(auth(), {
            ...initRequest,
            byteSize: 2 * 1024 * 1024,
        }, { ipAddress: 'x' })).rejects.toMatchObject({
            statusCode: 413,
            code: 'MOBILE_ATTACHMENT_SUBSCRIPTION_STORAGE_LIMIT',
        });
        expect(state.db.mobileAttachmentUpload.create).not.toHaveBeenCalled();
    });

    it('rechecks ownership/hash/MIME/magic and stays PENDING_SCAN when scanner evidence is absent', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({ tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters', provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], now: () => NOW });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const attachmentId = initialized.descriptor.attachmentId;
        const result = await service.complete(auth(), attachmentId, {
            attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' });
        expect(result).toEqual({ attachmentId, state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false });
        expect(state.attachment).toMatchObject({ observedSha256: 'b'.repeat(64), detectedMimeType: 'image/jpeg', quarantineReason: 'SCANNER_UNAVAILABLE' });

        const foreign = { ...auth(), device: { ...auth().device, id: '00000000-0000-4000-8000-000000000099' } };
        await expect(service.complete(foreign, attachmentId, {
            attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('rejects MIME/magic/hash metadata mismatch without claiming the object is clean', async () => {
        const state = database();
        const multipart = provider();
        (multipart.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
            byteSize: 128,
            sha256: 'c'.repeat(64),
            detectedMimeType: 'application/pdf',
            magicBytesVerified: false,
        });
        const service = createMobileAttachmentService({ tenantDb: () => state.client, secret: 'attachment-secret-at-least-32-characters', provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], now: () => NOW });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const attachmentId = initialized.descriptor.attachmentId;
        const result = await service.complete(auth(), attachmentId, {
            attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' });
        expect(result).toMatchObject({ state: 'REJECTED', scannerStatus: 'NOT_RUN', available: false });
        expect(state.attachment.quarantineReason).toBe('METADATA_VERIFICATION_FAILED');
        expect(multipart.delete).toHaveBeenCalledWith(expect.objectContaining({ attachmentId }));
        expect(state.attachment.storageDeletedAt).toEqual(NOW);
    });

    it('rejects role downgrade, credential-bearing provider intents, and malicious scanner results', async () => {
        const forbiddenState = database();
        const forbiddenAuth = { ...auth(), user: { ...auth().user, role: UserRole.VIEWER } };
        const forbiddenProvider = provider();
        const forbiddenService = createMobileAttachmentService({
            tenantDb: () => forbiddenState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: forbiddenProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        await expect(forbiddenService.init(forbiddenAuth, initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ATTACHMENT_FORBIDDEN' });
        expect(forbiddenProvider.initialize).not.toHaveBeenCalled();

        const invalidState = database();
        const invalidProvider = provider();
        (invalidProvider.initialize as ReturnType<typeof vi.fn>).mockResolvedValue({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{
                partNumber: 1,
                url: 'https://uploads.example.invalid/mobile-private/opaque',
                headers: { Authorization: 'secret-provider-credential' },
            }],
        });
        const invalidService = createMobileAttachmentService({
            tenantDb: () => invalidState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: invalidProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        await expect(invalidService.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(invalidProvider.abort).toHaveBeenCalledTimes(1);
        expect(invalidState.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });

        const maliciousState = database();
        const maliciousProvider = provider();
        const maliciousService = createMobileAttachmentService({
            tenantDb: () => maliciousState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: maliciousProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            scanner: { scan: vi.fn().mockResolvedValue('MALICIOUS') },
            now: () => NOW,
        });
        const initialized = await maliciousService.init(auth(), initRequest, { ipAddress: 'x' });
        const attachmentId = initialized.descriptor.attachmentId;
        await expect(maliciousService.complete(auth(), attachmentId, {
            attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).resolves.toEqual({
            attachmentId,
            state: 'REJECTED',
            scannerStatus: 'MALICIOUS',
            available: false,
        });
        expect(maliciousState.attachment.quarantineReason).toBe('MALWARE_DETECTED');
        expect(maliciousProvider.delete).toHaveBeenCalledTimes(1);
    });

    it('rejects unapproved, credentialed, IP-literal and broad-header upload intents', async () => {
        const cases: Array<(objectKey: string) => { url: string; headers?: Record<string, string> }> = [
            (objectKey: string) => ({ url: `https://user:pass@uploads.example.invalid/${objectKey}` }),
            (objectKey: string) => ({ url: `https://127.0.0.1/${objectKey}` }),
            (objectKey: string) => ({ url: `https://evil.example.invalid/${objectKey}` }),
            (objectKey: string) => ({ url: `https://uploads.example.invalid/${objectKey}`, headers: { 'X-Api-Key': 'secret' } }),
            (objectKey: string) => ({
                url: `https://uploads.example.invalid/${objectKey}`,
                headers: { 'content-range': `bytes 1-${initRequest.byteSize}/${initRequest.byteSize}` },
            }),
            (objectKey: string) => ({
                url: `https://uploads.example.invalid/${objectKey}`,
                headers: { 'content-range': `bytes 0-${initRequest.byteSize - 1}/${initRequest.byteSize + 1}` },
            }),
            (objectKey: string) => ({
                url: `https://uploads.example.invalid/${objectKey}`,
                headers: {
                    'content-range': `bytes 0-${initRequest.byteSize - 1}/${initRequest.byteSize}`,
                    'Content-Range': `bytes 0-${initRequest.byteSize - 1}/${initRequest.byteSize}`,
                },
            }),
            (objectKey: string) => ({ url: `https://uploads.example.invalid/${objectKey}-different-object` }),
            (objectKey: string) => ({ url: `https://uploads.example.invalid/prefix/${objectKey}/other-object` }),
        ];
        for (const build of cases) {
            const state = database();
            const multipart = provider();
            (multipart.initialize as ReturnType<typeof vi.fn>).mockImplementation(async (input: MobileMultipartInitializationInput) => {
                const intent = build(input.objectKey);
                return {
                    uploadId: 'opaque-upload-id',
                    expiresAt: new Date(NOW.getTime() + 900_000),
                    parts: [{ partNumber: 1, url: intent.url, headers: intent.headers }],
                };
            });
            const service = createMobileAttachmentService({
                tenantDb: () => state.client,
                secret: 'attachment-secret-at-least-32-characters',
                provider: multipart,
                allowedUploadHosts: ['uploads.example.invalid'],
                now: () => NOW,
            });
            await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
                .rejects.toMatchObject({ statusCode: 503 });
            expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });
            expect(multipart.abort).toHaveBeenCalledWith(expect.objectContaining({
                uploadId: 'opaque-upload-id',
            }));
        }
    });

    it('compensates a provider allocation when post-initialize authorization or persistence fails', async () => {
        const state = database();
        const multipart = provider();
        let transactionCall = 0;
        state.db.$transaction.mockImplementation(async (callback: (tx: typeof state.db) => Promise<unknown>) => {
            transactionCall += 1;
            if (transactionCall === 4) throw new Error('authorization changed before persistence');
            return callback(state.db);
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toThrow('authorization changed before persistence');
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(multipart.abort).toHaveBeenCalledWith(expect.objectContaining({
            uploadId: 'opaque-upload-id',
            objectKey: expect.stringMatching(/^mobile-private\/[a-f0-9]{64}$/),
        }));
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });
    });

    it('retains quota and retries a failed multipart abort from the durable ledger', async () => {
        const state = database();
        const multipart = provider();
        (multipart.initialize as ReturnType<typeof vi.fn>).mockImplementation(async (input: MobileMultipartInitializationInput) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{
                partNumber: 1,
                url: `https://uploads.example.invalid/${input.objectKey}-different-object`,
            }],
        }));
        (multipart.abort as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('provider unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(state.attachment).toMatchObject({
            state: 'REJECTED',
            providerLifecycle: 'MULTIPART',
            cleanupAction: 'ABORT',
            cleanupAttemptedAt: NOW,
            cleanupAvailableAt: expect.any(Date),
        });
        expect(state.attachment.storageDeletedAt).toBeUndefined();
        state.db.mobileAttachmentUpload.findMany.mockResolvedValue([state.attachment]);
        (multipart.abort as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });
    });

    it('deletes or durably retries objects when scanning or remote deletion fails', async () => {
        const scannerState = database();
        const scannerProvider = provider();
        const scannerService = createMobileAttachmentService({
            tenantDb: () => scannerState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: scannerProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            scanner: { scan: vi.fn().mockRejectedValue(new Error('scanner unavailable')) },
            now: () => NOW,
        });
        const initialized = await scannerService.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(scannerService.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE' });
        expect(scannerProvider.delete).not.toHaveBeenCalled();
        expect(scannerState.attachment).toMatchObject({
            state: 'PENDING_SCAN',
            quarantineReason: 'SCANNER_UNAVAILABLE',
            cleanupAction: null,
        });

        const retryState = database();
        const retryProvider = provider();
        (retryProvider.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
            byteSize: 128,
            sha256: 'c'.repeat(64),
            detectedMimeType: 'application/pdf',
            magicBytesVerified: false,
        });
        (retryProvider.delete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('delete unavailable'));
        const retryService = createMobileAttachmentService({
            tenantDb: () => retryState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: retryProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const retryInitialized = await retryService.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(retryService.complete(auth(), retryInitialized.descriptor.attachmentId, {
            attachmentId: retryInitialized.descriptor.attachmentId,
            uploadId: uploadToken(retryInitialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).resolves.toMatchObject({ state: 'REJECTED' });
        expect(retryState.attachment).toMatchObject({
            state: 'REJECTED',
            cleanupAttemptedAt: NOW,
        });
        expect(retryState.attachment.storageDeletedAt).toBeUndefined();

        retryState.db.mobileAttachmentUpload.findMany.mockResolvedValue([retryState.attachment]);
        (retryProvider.delete as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
        await expect(retryService.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(retryState.attachment.storageDeletedAt).toEqual(NOW);
    });

    it('aborts expired uploads, marks physical cleanup, and supports explicit cancellation', async () => {
        const state = database();
        const multipart = provider();
        let clock = NOW;
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        state.db.mobileAttachmentUpload.findMany.mockResolvedValue([state.attachment]);
        clock = new Date(NOW.getTime() + 901_000);
        state.setDatabaseClock(clock);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledWith(expect.objectContaining({
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
        }));
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: clock });

        const cancelState = database();
        const cancelProvider = provider();
        const cancelService = createMobileAttachmentService({
            tenantDb: () => cancelState.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: cancelProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const cancellable = await cancelService.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(cancelService.cancel(auth(), cancellable.descriptor.attachmentId))
            .resolves.toEqual({ attachmentId: cancellable.descriptor.attachmentId, state: 'REJECTED', storageDeleted: true });
        expect(cancelProvider.abort).toHaveBeenCalledTimes(1);
    });

    it('denies initialization from live read-only authority before advisory locks, reservations, or provider calls', async () => {
        const state = database();
        const multipart = provider();
        const mutationAuthorityCheck = vi.fn().mockRejectedValue(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(mutationAuthorityCheck).toHaveBeenCalledTimes(1);
        expect(state.db.$executeRaw).not.toHaveBeenCalled();
        expect(state.db.mobileAttachmentUpload.count).not.toHaveBeenCalled();
        expect(state.db.mobileAttachmentUpload.create).not.toHaveBeenCalled();
        expect(multipart.recoverInitialization).not.toHaveBeenCalled();
        expect(multipart.initialize).not.toHaveBeenCalled();
    });

    it('denies initialization from live blocked authority before provider work', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck: vi.fn().mockRejectedValue(accountMutationDenied('MOBILE_ACCOUNT_ACCESS_RESTRICTED')),
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' });
        expect(multipart.recoverInitialization).not.toHaveBeenCalled();
        expect(multipart.initialize).not.toHaveBeenCalled();
    });

    it('aborts a provider allocation when live authority flips before an upload intent can be published', async () => {
        const state = database();
        const multipart = provider();
        const readOnly = accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY');
        const mutationAuthorityCheck = vi.fn()
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({})
            .mockRejectedValueOnce(readOnly);
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck,
        });

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(mutationAuthorityCheck).toHaveBeenCalledTimes(3);
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });
    });

    it('denies an exact initialization replay after live authority becomes read only', async () => {
        const state = database();
        const multipart = provider();
        const mutationAuthorityCheck = vi.fn().mockResolvedValue({});
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck,
        });
        await service.init(auth(), initRequest, { ipAddress: 'x' });
        mutationAuthorityCheck.mockRejectedValue(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));

        await expect(service.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(multipart.initialize).toHaveBeenCalledTimes(1);
    });

    it('checks live authority before completion provider work and cleans a mid-flight read-only flip', async () => {
        const state = database();
        const multipart = provider();
        const mutationAuthorityCheck = vi.fn().mockResolvedValue({});
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            scanner: { scan: vi.fn().mockResolvedValue('CLEAN') },
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const completion = {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        };
        const callsBeforeCompletion = mutationAuthorityCheck.mock.calls.length;
        mutationAuthorityCheck.mockRejectedValue(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, completion, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(mutationAuthorityCheck.mock.calls.length).toBe(callsBeforeCompletion + 1);
        expect(multipart.complete).not.toHaveBeenCalled();

        mutationAuthorityCheck.mockResolvedValueOnce({}).mockRejectedValueOnce(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, completion, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(multipart.complete).toHaveBeenCalledTimes(1);
        expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });
    });

    it('rechecks live authority after scanning and never publishes AVAILABLE after a read-only flip', async () => {
        const state = database();
        const multipart = provider();
        const scanner = { scan: vi.fn().mockResolvedValue('CLEAN' as const) };
        const mutationAuthorityCheck = vi.fn().mockResolvedValue({});
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            scanner,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        mutationAuthorityCheck.mockReset();
        mutationAuthorityCheck
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({})
            .mockRejectedValueOnce(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(scanner.scan).toHaveBeenCalledTimes(1);
        expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: NOW });
    });

    it('denies a terminal completion replay when live authority becomes read only', async () => {
        const state = database();
        const multipart = provider();
        const mutationAuthorityCheck = vi.fn().mockResolvedValue({});
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            scanner: { scan: vi.fn().mockResolvedValue('CLEAN') },
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
            mutationAuthorityCheck,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const completion = {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: uploadToken(initialized),
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        };
        await service.complete(auth(), initialized.descriptor.attachmentId, completion, { ipAddress: 'x' });
        expect(multipart.complete).toHaveBeenCalledTimes(1);
        mutationAuthorityCheck.mockRejectedValue(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, completion, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(multipart.complete).toHaveBeenCalledTimes(1);
    });

    it('guards interactive cancellation while leaving technical expiry cleanup available', async () => {
        const state = database();
        const multipart = provider();
        const mutationAuthorityCheck = vi.fn().mockResolvedValue({});
        let clock = NOW;
        const service = createMobileAttachmentService({
            tenantDb: () => state.client,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
            mutationAuthorityCheck,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        mutationAuthorityCheck.mockRejectedValue(accountMutationDenied('MOBILE_ACCOUNT_READ_ONLY'));

        await expect(service.cancel(auth(), initialized.descriptor.attachmentId))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(multipart.abort).not.toHaveBeenCalled();
        const authorityCallsAfterCancel = mutationAuthorityCheck.mock.calls.length;

        state.db.mobileAttachmentUpload.findMany.mockResolvedValue([state.attachment]);
        clock = new Date(NOW.getTime() + 901_000);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledTimes(1);
        expect(mutationAuthorityCheck).toHaveBeenCalledTimes(authorityCallsAfterCancel);
    });
});
