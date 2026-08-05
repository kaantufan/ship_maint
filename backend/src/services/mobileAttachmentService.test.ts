import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { type MobileAuthContext } from './mobileAuthService';
import { createMobileAttachmentService, type MobileMultipartProvider } from './mobileAttachmentService';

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
        device: { id: IDS.device, sessionId: IDS.session, userId: IDS.user, companyId: IDS.company, platform: 'IOS' },
        user: { id: IDS.user, companyId: IDS.company, email: 'crew@example.com', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    };
}

function applyData(row: any, data: any) {
    return Object.fromEntries(Object.entries(data).map(([key, value]: [string, any]) => [
        key,
        value && typeof value === 'object' && 'increment' in value
            ? Number(row?.[key] ?? 0) + value.increment
            : value,
    ]));
}

function database() {
    let attachment: any = null;
    const db: any = {
        facility: { findFirst: vi.fn().mockResolvedValue({ id: IDS.facility, sector: 'MARITIME', slaEnabled: true }) },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) },
        workOrder: { findFirst: vi.fn().mockResolvedValue({ id: IDS.entity, assignedToId: IDS.user }) },
        part: { findFirst: vi.fn() },
        mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: IDS.device }) },
        mobileAttachmentUpload: {
            aggregate: vi.fn().mockResolvedValue({ _sum: { byteSize: 0n } }),
            count: vi.fn().mockResolvedValue(0),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn(async ({ data }: any) => {
                attachment = { state: 'UPLOADING', createdAt: NOW, ...data };
                return attachment;
            }),
            findFirst: vi.fn(async ({ where }: any) => attachment
                && attachment.id === where.id
                && attachment.userId === where.userId
                && attachment.deviceId === where.deviceId
                ? attachment : null),
            update: vi.fn(async ({ data }: any) => { attachment = { ...attachment, ...data }; return attachment; }),
            updateMany: vi.fn(async ({ where, data }: any) => {
                if (!attachment) return { count: 0 };
                if (data.completionLeaseToken && data.completionRequestHash
                    && attachment.completionLeaseToken
                    && attachment.completionLeaseExpiresAt > NOW) return { count: 0 };
                if (where?.completionLeaseToken && attachment.completionLeaseToken !== where.completionLeaseToken) return { count: 0 };
                if (where?.cleanupLeaseToken && attachment.cleanupLeaseToken !== where.cleanupLeaseToken) return { count: 0 };
                attachment = { ...attachment, ...applyData(attachment, data) };
                return { count: 1 };
            }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
    return { db, get attachment() { return attachment; } };
}

function provider(): MobileMultipartProvider {
    return {
        initialize: vi.fn(async (input) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}?partNumber=1` }],
        })),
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
}

const initRequest = {
    protocolVersion: 2,
    schemaVersion: 1,
    facilityId: IDS.facility,
    entityType: 'WorkOrder',
    entityId: IDS.entity,
    fileName: 'evidence.jpg',
    mimeType: 'image/jpeg',
    byteSize: 128,
    sha256: 'b'.repeat(64),
};

describe('mobile private attachment workflow', () => {
    it('creates a durable STAGED allocation before provider initialization and aborts-only when completion never finalizes', async () => {
        const state = database();
        const multipart = provider() as any;
        const callOrder: string[] = [];
        multipart.initialize.mockImplementation(async (input: any) => {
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
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });

        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('completion transport failed');

        expect(callOrder).toEqual(['initialize', 'abort']);
        expect(state.attachment.storageDeletedAt).toEqual(NOW);
    });

    it('durably records finalized-object phase before scanner failures and then deletes', async () => {
        const state = database();
        const multipart = provider() as any;
        multipart.delete.mockResolvedValue('ABSENT');
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            scanner: { scan: vi.fn().mockRejectedValue(new Error('scanner unavailable')) },
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('scanner unavailable');

        expect(state.attachment).toMatchObject({ finalizedObjectAt: NOW, storageDeletedAt: NOW });
        expect(multipart.delete).toHaveBeenCalledTimes(1);
    });

    it('never discovers healthy finalized attachments for background cleanup', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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

    it('claims completion before the provider call so a concurrent duplicate only observes durable progress', async () => {
        const state = database();
        const multipart = provider() as any;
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
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const request = {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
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
                uploadExpiresAt: expect.objectContaining({ gt: NOW }),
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
        const multipart = provider() as any;
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const durableUpdate = state.db.mobileAttachmentUpload.updateMany.getMockImplementation()!;
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async (args: any) => {
            if (args.data?.completionLeaseExpiresAt && !args.data?.completionRequestHash) return { count: 0 };
            return durableUpdate(args);
        });

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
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
        const multipart = provider() as any;
        const callOrder: string[] = [];
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async ({ data }: any) => {
            if (data.cleanupLeaseToken) callOrder.push('claim');
            return { count: 1 };
        });
        multipart.initialize.mockImplementation(async (input: any) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}-invalid` }],
        }));
        multipart.abort.mockImplementation(async () => {
            callOrder.push('abort');
            return 'ABSENT';
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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

    it('uses post-provider database time for the cleanup fence and refuses a lost lease mutation', async () => {
        const state = database();
        const multipart = provider() as any;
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
            uploadExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: NOW,
            cleanupAttemptCount: 0,
        }]);
        state.db.mobileAttachmentUpload.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        multipart.abort.mockImplementation(async () => {
            clock = late;
            return 'ABSENT';
        });
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
        });

        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 0 });
        const postProviderWrite = state.db.mobileAttachmentUpload.updateMany.mock.calls[1][0];
        expect(postProviderWrite.where.cleanupLeaseExpiresAt.gt).toEqual(late);
        expect(postProviderWrite.where.cleanupLeaseToken).toEqual(expect.any(String));
    });

    it('deletes when provider completion succeeds but the finalized ledger write fails', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const durableUpdate = state.db.mobileAttachmentUpload.updateMany.getMockImplementation()!;
        state.db.mobileAttachmentUpload.updateMany.mockImplementation(async (args: any) => {
            if (args.data?.state === 'UPLOADED') throw new Error('finalized ledger unavailable');
            return durableUpdate(args);
        });

        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('finalized ledger unavailable');

        expect(multipart.delete).toHaveBeenCalledTimes(1);
        expect(multipart.abort).not.toHaveBeenCalled();
    });

    it('keeps the explicit ABORT action after a pre-finalization abort failure', async () => {
        const state = database();
        const multipart = provider() as any;
        multipart.complete.mockRejectedValueOnce(new Error('complete failed before finalization'));
        multipart.reconcile.mockResolvedValueOnce('MULTIPART');
        multipart.abort.mockRejectedValueOnce(new Error('abort unavailable'));
        let clock = NOW;
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(service.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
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
        const multipart = provider() as any;
        multipart.initialize.mockImplementation(async (input: any) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: `https://uploads.example.invalid/${input.objectKey}-invalid` }],
        }));
        multipart.abort.mockResolvedValueOnce('OBJECT');
        multipart.reconcile.mockResolvedValueOnce('OBJECT');
        multipart.delete.mockRejectedValueOnce(new Error('delete unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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
            uploadExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: NOW,
            cleanupAttemptCount: 0,
        }]);
        state.db.mobileAttachmentUpload.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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
            tenantDb: () => state.db,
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
        const multipart = provider() as any;
        const rows = Array.from({ length: 101 }, (_, index) => ({
            id: `attachment-${String(index).padStart(3, '0')}`,
            clientAllocationId: `allocation-${index}`,
            companyId: IDS.company,
            objectKey: `mobile-private/${String(index).padStart(64, '0')}`,
            state: 'STAGED', providerLifecycle: 'ALLOCATING', cleanupAction: 'ABORT',
            cleanupReason: 'ALLOCATION_INITIALIZATION_PENDING', uploadExpiresAt: new Date(NOW.getTime() - 1),
            createdAt: new Date(NOW.getTime() + index), cleanupAttemptCount: 0,
            ...(index === 0 ? { cleanupLeaseExpiresAt: new Date(NOW.getTime() - 1) } : {}),
        }));
        state.db.mobileAttachmentUpload.findMany
            .mockResolvedValueOnce(rows.slice(0, 100))
            .mockResolvedValueOnce(rows.slice(100));
        state.db.mobileAttachmentUpload.updateMany.mockResolvedValue({ count: 1 });
        multipart.abort.mockRejectedValueOnce(new Error('first abort unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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
                uploadExpiresAt: expect.objectContaining({ lte: NOW }),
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
        const multipart = provider() as any;
        state.db.mobileAttachmentUpload.updateMany
            .mockRejectedValueOnce(new Error('ledger write unavailable'));
        multipart.abort.mockRejectedValueOnce(new Error('provider abort unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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
        const service = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], now: () => NOW });
        const result = await service.init(auth(), initRequest, { ipAddress: 'x' });
        expect(result.descriptor).toMatchObject({ attachmentId: expect.any(String), state: 'UPLOADING', sha256: 'b'.repeat(64) });
        expect(result.multipartIntent).toEqual({
            uploadId: 'opaque-upload-id',
            expiresAt: '2026-08-05T02:15:00.000Z',
            parts: [{ partNumber: 1, url: expect.stringMatching(/^https:\/\/uploads\.example\.invalid\/mobile-private\/[a-f0-9]{64}\?partNumber=1$/) }],
        });
        expect(JSON.stringify(result)).not.toMatch(/bucket|objectKey|credentials/i);
        expect(state.attachment.objectKey).toMatch(/^mobile-private\/[a-f0-9]{64}$/);
        expect(state.attachment.objectKey).not.toContain(IDS.company);
        expect(state.attachment.objectKey).not.toContain(result.descriptor.attachmentId);
        expect(state.attachment.providerUploadIdCiphertext).not.toContain('opaque-upload-id');
        expect(state.attachment.uploadExpiresAt).toEqual(new Date('2026-08-05T02:15:00.000Z'));
    });

    it('fails closed when no private provider exists or quota is exceeded', async () => {
        const state = database();
        const unavailable = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', now: () => NOW });
        await expect(unavailable.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE' });

        state.db.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 250n } });
        const quota = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: provider(), allowedUploadHosts: ['uploads.example.invalid'], facilityQuotaBytes: 300, now: () => NOW });
        await expect(quota.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 413, code: 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED' });
        expect(state.db.mobileAttachmentUpload.aggregate).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ storageDeletedAt: null }),
        }));
    });

    it('rechecks ownership/hash/MIME/magic and stays PENDING_SCAN when scanner evidence is absent', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], now: () => NOW });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const attachmentId = initialized.descriptor.attachmentId;
        const result = await service.complete(auth(), attachmentId, {
            attachmentId,
            uploadId: 'opaque-upload-id',
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' });
        expect(result).toEqual({ attachmentId, state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false });
        expect(state.attachment).toMatchObject({ observedSha256: 'b'.repeat(64), detectedMimeType: 'image/jpeg', quarantineReason: 'SCANNER_UNAVAILABLE' });

        const foreign = { ...auth(), device: { ...auth().device, id: '00000000-0000-4000-8000-000000000099' } };
        await expect(service.complete(foreign, attachmentId, {
            attachmentId,
            uploadId: 'opaque-upload-id',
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
        const service = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: multipart, allowedUploadHosts: ['uploads.example.invalid'], now: () => NOW });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const attachmentId = initialized.descriptor.attachmentId;
        const result = await service.complete(auth(), attachmentId, {
            attachmentId,
            uploadId: 'opaque-upload-id',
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
            tenantDb: () => forbiddenState.db,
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
            tenantDb: () => invalidState.db,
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
            tenantDb: () => maliciousState.db,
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
            uploadId: 'opaque-upload-id',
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
        const cases = [
            (objectKey: string) => ({ url: `https://user:pass@uploads.example.invalid/${objectKey}` }),
            (objectKey: string) => ({ url: `https://127.0.0.1/${objectKey}` }),
            (objectKey: string) => ({ url: `https://evil.example.invalid/${objectKey}` }),
            (objectKey: string) => ({ url: `https://uploads.example.invalid/${objectKey}`, headers: { 'X-Api-Key': 'secret' } }),
            (objectKey: string) => ({ url: `https://uploads.example.invalid/${objectKey}-different-object` }),
            (objectKey: string) => ({ url: `https://uploads.example.invalid/prefix/${objectKey}/other-object` }),
        ];
        for (const build of cases) {
            const state = database();
            const multipart = provider();
            (multipart.initialize as ReturnType<typeof vi.fn>).mockImplementation(async (input: any) => {
                const intent = build(input.objectKey);
                return {
                    uploadId: 'opaque-upload-id',
                    expiresAt: new Date(NOW.getTime() + 900_000),
                    parts: [{ partNumber: 1, url: intent.url, headers: (intent as any).headers }],
                };
            });
            const service = createMobileAttachmentService({
                tenantDb: () => state.db,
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
        state.db.$transaction
            .mockImplementationOnce(async (callback: (tx: any) => Promise<unknown>) => callback(state.db))
            .mockRejectedValueOnce(new Error('authorization changed before persistence'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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
        (multipart.initialize as ReturnType<typeof vi.fn>).mockImplementation(async (input: any) => ({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{
                partNumber: 1,
                url: `https://uploads.example.invalid/${input.objectKey}-different-object`,
            }],
        }));
        (multipart.abort as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('provider unavailable'));
        const service = createMobileAttachmentService({
            tenantDb: () => state.db,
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
            tenantDb: () => scannerState.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: scannerProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            scanner: { scan: vi.fn().mockRejectedValue(new Error('scanner unavailable')) },
            now: () => NOW,
        });
        const initialized = await scannerService.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(scannerService.complete(auth(), initialized.descriptor.attachmentId, {
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' })).rejects.toThrow('scanner unavailable');
        expect(scannerProvider.delete).toHaveBeenCalledTimes(1);
        expect(scannerState.attachment).toMatchObject({
            state: 'REJECTED',
            quarantineReason: 'COMPLETION_PIPELINE_FAILED',
            storageDeletedAt: NOW,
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
            tenantDb: () => retryState.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: retryProvider,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => NOW,
        });
        const retryInitialized = await retryService.init(auth(), initRequest, { ipAddress: 'x' });
        await expect(retryService.complete(auth(), retryInitialized.descriptor.attachmentId, {
            attachmentId: retryInitialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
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
            tenantDb: () => state.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: multipart,
            allowedUploadHosts: ['uploads.example.invalid'],
            now: () => clock,
        });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        state.db.mobileAttachmentUpload.findMany.mockResolvedValue([state.attachment]);
        clock = new Date(NOW.getTime() + 901_000);
        await expect(service.cleanupExpired(IDS.company)).resolves.toEqual({ discovered: 1, cleaned: 1 });
        expect(multipart.abort).toHaveBeenCalledWith(expect.objectContaining({
            attachmentId: initialized.descriptor.attachmentId,
            uploadId: 'opaque-upload-id',
        }));
        expect(state.attachment).toMatchObject({ state: 'REJECTED', storageDeletedAt: clock });

        const cancelState = database();
        const cancelProvider = provider();
        const cancelService = createMobileAttachmentService({
            tenantDb: () => cancelState.db,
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
});
