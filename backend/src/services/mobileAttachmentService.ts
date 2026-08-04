import crypto from 'crypto';
import { LogAction, Prisma, UserRole } from '@prisma/client';
import {
    MobileAttachmentCompleteRequestSchema,
    MobileAttachmentInitRequestSchema,
    type MobileAttachmentCompleteRequest,
    type MobileAttachmentInitRequest,
} from '@neryth/shared/mobile';
import { config } from '../config';
import { getTenantPrisma } from '../config/tenantPrisma';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { getFacilityCapabilities } from './capabilityService';
import { mobileAllowedOperationTypes } from './mobileAuthorizationService';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    assertSupportedMobileProtocol,
} from './mobileSyncProtocol';

type RequestContext = { ipAddress: string; requestId?: string };

export type MobileMultipartProvider = {
    initialize(input: {
        attachmentId: string;
        objectKey: string;
        mimeType: string;
        byteSize: number;
        partSize: number;
    }): Promise<{
        uploadId: string;
        expiresAt: Date;
        parts: Array<{ partNumber: number; url: string; headers?: Record<string, string> }>;
    }>;
    complete(input: {
        attachmentId: string;
        objectKey: string;
        uploadId: string;
        parts: Array<{ partNumber: number; etag: string }>;
    }): Promise<{
        byteSize: number;
        sha256: string;
        detectedMimeType: string;
        magicBytesVerified: boolean;
    }>;
};

export type MobileMalwareScanner = {
    scan(input: { attachmentId: string; objectKey: string; sha256: string }): Promise<'CLEAN' | 'MALICIOUS' | 'PENDING' | 'UNAVAILABLE'>;
};

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf', 'video/mp4']);

function uploadDigest(secret: string, attachmentId: string, uploadId: string): string {
    return crypto.createHmac('sha256', secret).update(`${attachmentId}\u0000${uploadId}`).digest('hex');
}

function safeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function assertEntityScope(
    db: any,
    auth: MobileAuthContext,
    facilityId: string,
    entityType: string,
    entityId: string,
): Promise<void> {
    if (entityType === 'WorkOrder') {
        const mayAccessAllWork = auth.user.role === UserRole.ADMIN
            || auth.user.role === UserRole.SUPER_ADMIN
            || auth.user.role === UserRole.MANAGER;
        const entity = await db.workOrder.findFirst({
            where: {
                id: entityId,
                facilityId,
                deletedAt: null,
                ...(mayAccessAllWork ? {} : { assignedToId: auth.user.id }),
            },
            select: { id: true },
        });
        if (entity) return;
    } else if (entityType === 'Part') {
        const entity = await db.part.findFirst({ where: { id: entityId, deletedAt: null, system: { facilityId, deletedAt: null } }, select: { id: true } });
        if (entity) return;
    }
    throw new MobileApiError(404, 'MOBILE_ATTACHMENT_ENTITY_NOT_FOUND', 'Attachment parent was not found in the authorized facility');
}

function assertProviderIntent(
    initialized: Awaited<ReturnType<MobileMultipartProvider['initialize']>>,
    auth: MobileAuthContext,
    attachmentId: string,
    currentTime: Date,
): void {
    const expiresAt = initialized.expiresAt instanceof Date ? initialized.expiresAt : new Date(NaN);
    const partNumbers = initialized.parts.map((part) => part.partNumber);
    const sensitiveHeader = /^(authorization|cookie|proxy-authorization|x-amz-security-token|x-goog-security-token)$/i;
    const invalidHeaders = initialized.parts.some((part) => Object.entries(part.headers ?? {}).some(([name, value]) => (
        sensitiveHeader.test(name)
        || name.length > 256
        || value.length > 8_192
        || /[\r\n]/.test(name)
        || /[\r\n]/.test(value)
    )));
    if (!initialized.uploadId || initialized.uploadId.length > 512
        || initialized.uploadId.includes(auth.user.companyId)
        || initialized.uploadId.includes(attachmentId)
        || !Number.isFinite(expiresAt.getTime())
        || expiresAt <= currentTime
        || expiresAt.getTime() - currentTime.getTime() > 24 * 60 * 60 * 1_000
        || initialized.parts.length < 1 || initialized.parts.length > 10_000
        || new Set(partNumbers).size !== partNumbers.length
        || invalidHeaders
        || initialized.parts.some((part) => !Number.isInteger(part.partNumber)
            || part.partNumber < 1
            || part.partNumber > 10_000
            || !part.url.startsWith('https://')
            || part.url.length > 8_192
            || part.url.includes(auth.user.companyId)
            || part.url.includes(attachmentId))) {
        throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_INVALID', 'Private multipart provider returned an invalid upload intent');
    }
}

export function createMobileAttachmentService(dependencies: {
    tenantDb: (companyId: string) => any;
    secret: string;
    provider?: MobileMultipartProvider;
    scanner?: MobileMalwareScanner;
    now?: () => Date;
    maximumFileBytes?: number;
    facilityQuotaBytes?: number;
}) {
    const now = dependencies.now ?? (() => new Date());
    const maximumFileBytes = dependencies.maximumFileBytes ?? 25 * 1024 * 1024;
    const facilityQuotaBytes = dependencies.facilityQuotaBytes ?? 250 * 1024 * 1024;

    async function init(auth: MobileAuthContext, input: unknown, context: RequestContext) {
        const parsed = MobileAttachmentInitRequestSchema.safeParse(input);
        if (!parsed.success) throw new MobileApiError(400, 'MOBILE_ATTACHMENT_INVALID', 'Attachment initialization request is invalid');
        const request = parsed.data as MobileAttachmentInitRequest;
        assertSupportedMobileProtocol(request.protocolVersion);
        if (request.schemaVersion !== MOBILE_SCHEMA_VERSION) {
            throw new MobileApiError(426, 'MOBILE_SCHEMA_UNSUPPORTED', 'Attachment upload schema is unsupported');
        }
        if (!ALLOWED_MIME_TYPES.has(request.mimeType)) {
            throw new MobileApiError(415, 'MOBILE_ATTACHMENT_MIME_UNSUPPORTED', 'Attachment MIME type is not supported');
        }
        if (request.byteSize > maximumFileBytes) {
            throw new MobileApiError(413, 'MOBILE_ATTACHMENT_TOO_LARGE', 'Attachment exceeds the per-file quota');
        }
        if (!dependencies.provider) {
            throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE', 'Private multipart upload provider is unavailable');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        const attachmentId = crypto.randomUUID();
        const objectKey = `mobile-private/${crypto.randomBytes(32).toString('hex')}`;
        await db.$transaction(async (tx: any) => {
            const facility = await tx.facility.findFirst({
                where: { id: request.facilityId, isActive: true, deletedAt: null },
                select: { id: true, sector: true, slaEnabled: true },
            });
            const assigned = facility && (auth.user.role === 'ADMIN' || auth.user.role === 'SUPER_ADMIN'
                || await tx.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId: request.facilityId }, select: { id: true } }));
            if (!assigned) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
            if (!mobileAllowedOperationTypes(auth.user.role, getFacilityCapabilities(auth.user as any, facility as any)).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                throw new MobileApiError(403, 'MOBILE_ATTACHMENT_FORBIDDEN', 'Current role or facility capability forbids attachment evidence');
            }
            await assertEntityScope(tx, auth, request.facilityId, request.entityType, request.entityId);
            const quota = await tx.mobileAttachmentUpload.aggregate({
                where: { facilityId: request.facilityId, state: { not: 'REJECTED' } },
                _sum: { byteSize: true },
            });
            const used = BigInt(quota._sum.byteSize?.toString?.() ?? '0');
            if (used + BigInt(request.byteSize) > BigInt(facilityQuotaBytes)) {
                throw new MobileApiError(413, 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED', 'Facility attachment quota would be exceeded');
            }
        });
        const initialized = await dependencies.provider.initialize({
            attachmentId,
            objectKey,
            mimeType: request.mimeType,
            byteSize: request.byteSize,
            partSize: 5 * 1024 * 1024,
        });
        assertProviderIntent(initialized, auth, attachmentId, now());
        const row = await db.$transaction(async (tx: any) => {
            const facility = await tx.facility.findFirst({
                where: { id: request.facilityId, isActive: true, deletedAt: null },
                select: { id: true, sector: true, slaEnabled: true },
            });
            const assigned = facility && (auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
                || await tx.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId: request.facilityId }, select: { id: true } }));
            const currentDevice = await tx.mobileDevice.findFirst({
                where: {
                    id: auth.device.id,
                    userId: auth.user.id,
                    sessionId: auth.device.sessionId,
                    isActive: true,
                    revokedAt: null,
                    refreshExpiresAt: { gt: now() },
                    authzFingerprint: auth.authzFingerprint,
                },
                select: { id: true },
            });
            if (!assigned || !currentDevice
                || !mobileAllowedOperationTypes(auth.user.role, getFacilityCapabilities(auth.user as any, facility as any)).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                throw new MobileApiError(403, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile attachment authorization changed before initialization completed');
            }
            await assertEntityScope(tx, auth, request.facilityId, request.entityType, request.entityId);
            const quota = await tx.mobileAttachmentUpload.aggregate({
                where: { facilityId: request.facilityId, state: { not: 'REJECTED' } },
                _sum: { byteSize: true },
            });
            const used = BigInt(quota._sum.byteSize?.toString?.() ?? '0');
            if (used + BigInt(request.byteSize) > BigInt(facilityQuotaBytes)) {
                throw new MobileApiError(413, 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED', 'Facility attachment quota would be exceeded');
            }
            const created = await tx.mobileAttachmentUpload.create({
                data: {
                    id: attachmentId,
                    companyId: auth.user.companyId,
                    facilityId: request.facilityId,
                    userId: auth.user.id,
                    deviceId: auth.device.id,
                    entityType: request.entityType,
                    entityId: request.entityId,
                    fileName: request.fileName,
                    declaredMimeType: request.mimeType,
                    byteSize: BigInt(request.byteSize),
                    declaredSha256: request.sha256,
                    objectKey,
                    providerUploadHash: uploadDigest(dependencies.secret, attachmentId, initialized.uploadId),
                    state: 'UPLOADING',
                },
            });
            await tx.activityLog.create({
                data: {
                    userId: auth.user.id,
                    userNameSnapshot: auth.user.name,
                    action: LogAction.UPLOAD,
                    entityType: 'MobileAttachmentUpload',
                    entityId: attachmentId,
                    description: 'MOBILE_ATTACHMENT_UPLOAD_INITIALIZED',
                    eventCode: 'MOBILE_ATTACHMENT_UPLOAD_INITIALIZED',
                    category: 'MOBILE_ATTACHMENT',
                    companyId: auth.user.companyId,
                    facilityId: request.facilityId,
                    requestId: context.requestId,
                    ipAddress: context.ipAddress,
                    outcome: 'UPLOADING',
                    metadata: { byteSize: request.byteSize, mimeType: request.mimeType },
                },
            });
            return created;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        return {
            descriptor: {
                protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
                schemaVersion: MOBILE_SCHEMA_VERSION,
                attachmentId: row.id,
                companyId: auth.user.companyId,
                facilityId: row.facilityId,
                entityType: row.entityType,
                entityId: row.entityId,
                fileName: row.fileName,
                mimeType: row.declaredMimeType,
                byteSize: Number(row.byteSize),
                sha256: row.declaredSha256,
                state: row.state,
                createdAt: row.createdAt.toISOString(),
            },
            multipartIntent: {
                uploadId: initialized.uploadId,
                expiresAt: initialized.expiresAt.toISOString(),
                parts: initialized.parts.map(({
                    partNumber,
                    url,
                    headers,
                }: { partNumber: number; url: string; headers?: Record<string, string> }) => ({
                    partNumber,
                    url,
                    ...(headers ? { headers } : {}),
                })),
            },
        };
    }

    async function complete(auth: MobileAuthContext, attachmentId: string, input: unknown, context: RequestContext) {
        const parsed = MobileAttachmentCompleteRequestSchema.safeParse(input);
        if (!parsed.success || parsed.data.attachmentId !== attachmentId) {
            throw new MobileApiError(400, 'MOBILE_ATTACHMENT_INVALID', 'Attachment completion request is invalid');
        }
        if (!dependencies.provider) {
            throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE', 'Private multipart upload provider is unavailable');
        }
        const request = parsed.data as MobileAttachmentCompleteRequest;
        const db = dependencies.tenantDb(auth.user.companyId);
        const staged = await db.mobileAttachmentUpload.findFirst({
            where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id, state: 'UPLOADING' },
        });
        if (!staged) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
        if (!safeEqual(staged.providerUploadHash, uploadDigest(dependencies.secret, attachmentId, request.uploadId))) {
            throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
        }
        const observed = await dependencies.provider.complete({
            attachmentId,
            objectKey: staged.objectKey,
            uploadId: request.uploadId,
            parts: request.parts,
        });
        const stagedMetadataValid = observed.byteSize === Number(staged.byteSize)
            && observed.sha256 === staged.declaredSha256
            && observed.detectedMimeType === staged.declaredMimeType
            && observed.magicBytesVerified === true;
        const scannerVerdict = stagedMetadataValid && dependencies.scanner
            ? await dependencies.scanner.scan({ attachmentId, objectKey: staged.objectKey, sha256: observed.sha256 })
            : null;
        const result = await db.$transaction(async (tx: any) => {
            const current = await tx.mobileAttachmentUpload.findFirst({
                where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id, facilityId: staged.facilityId, state: 'UPLOADING' },
            });
            const device = await tx.mobileDevice.findFirst({
                where: {
                    id: auth.device.id,
                    userId: auth.user.id,
                    sessionId: auth.device.sessionId,
                    isActive: true,
                    revokedAt: null,
                    refreshExpiresAt: { gt: now() },
                    authzFingerprint: auth.authzFingerprint,
                },
                select: { id: true },
            });
            if (!current || !device) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
            const facility = await tx.facility.findFirst({
                where: { id: current.facilityId, isActive: true, deletedAt: null },
                select: { id: true, sector: true, slaEnabled: true },
            });
            const assigned = facility && (auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
                || await tx.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId: current.facilityId }, select: { id: true } }));
            if (!assigned
                || !mobileAllowedOperationTypes(auth.user.role, getFacilityCapabilities(auth.user as any, facility as any)).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
            }
            await assertEntityScope(tx, auth, current.facilityId, current.entityType, current.entityId);
            const metadataValid = observed.byteSize === Number(current.byteSize)
                && observed.sha256 === current.declaredSha256
                && observed.detectedMimeType === current.declaredMimeType
                && observed.magicBytesVerified === true;
            let state: 'REJECTED' | 'PENDING_SCAN' | 'AVAILABLE' | 'QUARANTINED' = metadataValid ? 'PENDING_SCAN' : 'REJECTED';
            let scannerStatus = metadataValid ? 'UNAVAILABLE' : 'NOT_RUN';
            let quarantineReason: string | null = metadataValid ? 'SCANNER_UNAVAILABLE' : 'METADATA_VERIFICATION_FAILED';
            if (metadataValid && scannerVerdict) {
                scannerStatus = scannerVerdict;
                if (scannerVerdict === 'CLEAN') {
                    state = 'AVAILABLE';
                    quarantineReason = null;
                } else if (scannerVerdict === 'MALICIOUS') {
                    state = 'REJECTED';
                    quarantineReason = 'MALWARE_DETECTED';
                } else if (scannerVerdict === 'PENDING') {
                    state = 'QUARANTINED';
                    quarantineReason = 'SCAN_PENDING';
                }
            }
            const updated = await tx.mobileAttachmentUpload.update({
                where: { id: current.id },
                data: {
                    detectedMimeType: observed.detectedMimeType,
                    observedSha256: observed.sha256,
                    state,
                    scannerStatus,
                    quarantineReason,
                    completedAt: now(),
                },
            });
            await tx.activityLog.create({
                data: {
                    userId: auth.user.id,
                    userNameSnapshot: auth.user.name,
                    action: LogAction.UPLOAD,
                    entityType: 'MobileAttachmentUpload',
                    entityId: attachmentId,
                    description: 'MOBILE_ATTACHMENT_UPLOAD_COMPLETED',
                    eventCode: 'MOBILE_ATTACHMENT_UPLOAD_COMPLETED',
                    category: 'MOBILE_ATTACHMENT',
                    companyId: auth.user.companyId,
                    facilityId: current.facilityId,
                    requestId: context.requestId,
                    ipAddress: context.ipAddress,
                    outcome: state,
                    metadata: { scannerStatus, metadataValid },
                },
            });
            return updated;
        });
        return {
            attachmentId: result.id,
            state: result.state,
            scannerStatus: result.scannerStatus,
            available: result.state === 'AVAILABLE',
        };
    }

    return { init, complete };
}

export const mobileAttachmentService = createMobileAttachmentService({
    tenantDb: getTenantPrisma,
    secret: config.jwtSecret || 'unconfigured-mobile-attachment-secret-do-not-use',
});
