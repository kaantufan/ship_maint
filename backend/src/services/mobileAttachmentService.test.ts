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
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
    db.$transaction = vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db));
    return { db, get attachment() { return attachment; } };
}

function provider(): MobileMultipartProvider {
    return {
        initialize: vi.fn().mockResolvedValue({
            uploadId: 'opaque-upload-id',
            expiresAt: new Date(NOW.getTime() + 900_000),
            parts: [{ partNumber: 1, url: 'https://uploads.example.invalid/presigned-part' }],
        }),
        complete: vi.fn().mockResolvedValue({
            byteSize: 128,
            sha256: 'b'.repeat(64),
            detectedMimeType: 'image/jpeg',
            magicBytesVerified: true,
        }),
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
    it('returns only an opaque ID and private multipart intent without bucket/key/credentials', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: multipart, now: () => NOW });
        const result = await service.init(auth(), initRequest, { ipAddress: 'x' });
        expect(result.descriptor).toMatchObject({ attachmentId: expect.any(String), state: 'UPLOADING', sha256: 'b'.repeat(64) });
        expect(result.multipartIntent).toEqual({
            uploadId: 'opaque-upload-id',
            expiresAt: '2026-08-05T02:15:00.000Z',
            parts: [{ partNumber: 1, url: 'https://uploads.example.invalid/presigned-part' }],
        });
        expect(JSON.stringify(result)).not.toMatch(/bucket|objectKey|credentials/i);
        expect(state.attachment.objectKey).toMatch(/^mobile-private\/[a-f0-9]{64}$/);
        expect(state.attachment.objectKey).not.toContain(IDS.company);
        expect(state.attachment.objectKey).not.toContain(result.descriptor.attachmentId);
    });

    it('fails closed when no private provider exists or quota is exceeded', async () => {
        const state = database();
        const unavailable = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', now: () => NOW });
        await expect(unavailable.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE' });

        state.db.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 250n } });
        const quota = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: provider(), facilityQuotaBytes: 300, now: () => NOW });
        await expect(quota.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 413, code: 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED' });
    });

    it('rechecks ownership/hash/MIME/magic and stays PENDING_SCAN when scanner evidence is absent', async () => {
        const state = database();
        const multipart = provider();
        const service = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: multipart, now: () => NOW });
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
        const service = createMobileAttachmentService({ tenantDb: () => state.db, secret: 'attachment-secret-at-least-32-characters', provider: multipart, now: () => NOW });
        const initialized = await service.init(auth(), initRequest, { ipAddress: 'x' });
        const attachmentId = initialized.descriptor.attachmentId;
        const result = await service.complete(auth(), attachmentId, {
            attachmentId,
            uploadId: 'opaque-upload-id',
            parts: [{ partNumber: 1, etag: 'etag-1' }],
        }, { ipAddress: 'x' });
        expect(result).toMatchObject({ state: 'REJECTED', scannerStatus: 'NOT_RUN', available: false });
        expect(state.attachment.quarantineReason).toBe('METADATA_VERIFICATION_FAILED');
    });

    it('rejects role downgrade, credential-bearing provider intents, and malicious scanner results', async () => {
        const forbiddenState = database();
        const forbiddenAuth = { ...auth(), user: { ...auth().user, role: UserRole.VIEWER } };
        const forbiddenProvider = provider();
        const forbiddenService = createMobileAttachmentService({
            tenantDb: () => forbiddenState.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: forbiddenProvider,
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
                url: 'https://uploads.example.invalid/presigned-part',
                headers: { Authorization: 'secret-provider-credential' },
            }],
        });
        const invalidService = createMobileAttachmentService({
            tenantDb: () => invalidState.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: invalidProvider,
            now: () => NOW,
        });
        await expect(invalidService.init(auth(), initRequest, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_ATTACHMENT_PROVIDER_INVALID' });
        expect(invalidState.attachment).toBeNull();

        const maliciousState = database();
        const maliciousProvider = provider();
        const maliciousService = createMobileAttachmentService({
            tenantDb: () => maliciousState.db,
            secret: 'attachment-secret-at-least-32-characters',
            provider: maliciousProvider,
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
    });
});
