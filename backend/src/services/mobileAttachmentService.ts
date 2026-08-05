import crypto from 'crypto';
import net from 'net';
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
        allocationId: string;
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
        allocationId: string;
        objectKey: string;
        uploadId: string;
        parts: Array<{ partNumber: number; etag: string }>;
    }): Promise<{
        byteSize: number;
        sha256: string;
        detectedMimeType: string;
        magicBytesVerified: boolean;
    }>;
    abort(input: { attachmentId: string; allocationId: string; objectKey: string; uploadId?: string }): Promise<MobileAttachmentProviderReconciliation>;
    delete(input: { attachmentId: string; allocationId: string; objectKey: string }): Promise<MobileAttachmentProviderReconciliation>;
    reconcile(input: { attachmentId: string; allocationId: string; objectKey: string }): Promise<MobileAttachmentProviderReconciliation>;
};

/** A commissioned provider must prove physical absence; no adapter is assumed. */
export type MobileAttachmentProviderReconciliation = 'ABSENT' | 'MULTIPART' | 'OBJECT';

/** Small per-principal/device cap across facilities; reservations remain quota-counted until absence is proven. */
export const MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT = 5;

export type MobileMalwareScanner = {
    scan(input: { attachmentId: string; objectKey: string; sha256: string }): Promise<'CLEAN' | 'MALICIOUS' | 'PENDING' | 'UNAVAILABLE'>;
};

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf', 'video/mp4']);
const ATTACHMENT_RECOVERY_GRACE_MS = 15 * 60_000;
type MobileAttachmentCleanupAction = 'ABORT' | 'DELETE';

function uploadDigest(secret: string, attachmentId: string, uploadId: string): string {
    return crypto.createHmac('sha256', secret).update(`${attachmentId}\u0000${uploadId}`).digest('hex');
}

function encryptUploadId(secret: string, attachmentId: string, uploadId: string): string {
    const key = crypto.createHash('sha256').update(`mobile-upload-id:${secret}`).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(attachmentId));
    const ciphertext = Buffer.concat([cipher.update(uploadId, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.');
}

function decryptUploadId(secret: string, attachmentId: string, encoded: string): string {
    try {
        const [ivEncoded, tagEncoded, ciphertextEncoded, extra] = encoded.split('.');
        if (extra !== undefined) throw new Error('invalid');
        const key = crypto.createHash('sha256').update(`mobile-upload-id:${secret}`).digest();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivEncoded, 'base64url'));
        decipher.setAAD(Buffer.from(attachmentId));
        decipher.setAuthTag(Buffer.from(tagEncoded, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(ciphertextEncoded, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
        throw new MobileApiError(503, 'MOBILE_ATTACHMENT_CLEANUP_INVALID', 'Attachment upload cleanup metadata is invalid');
    }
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
    objectKey: string,
    mimeType: string,
    allowedUploadHosts: ReadonlySet<string>,
    currentTime: Date,
): void {
    const expiresAt = initialized.expiresAt instanceof Date ? initialized.expiresAt : new Date(NaN);
    const partNumbers = initialized.parts.map((part) => part.partNumber);
    const allowedHeaders = new Set(['content-type', 'content-md5', 'x-amz-checksum-sha256', 'x-amz-content-sha256']);
    const invalidHeaders = initialized.parts.some((part) => Object.entries(part.headers ?? {}).some(([name, value]) => (
        !allowedHeaders.has(name.toLowerCase())
        || (name.toLowerCase() === 'content-type' && value !== mimeType)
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
        || initialized.parts.some((part) => {
            if (!Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > 10_000 || part.url.length > 8_192) return true;
            try {
                const url = new URL(part.url);
                const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
                const decodedPath = decodeURIComponent(url.pathname);
                return url.protocol !== 'https:'
                    || Boolean(url.username || url.password)
                    || net.isIP(hostname) !== 0
                    || hostname === 'localhost'
                    || hostname.endsWith('.localhost')
                    || !allowedUploadHosts.has(hostname)
                    || decodedPath !== `/${objectKey}`
                    || part.url.includes(auth.user.companyId)
                    || part.url.includes(attachmentId);
            } catch {
                return true;
            }
        })) {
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
    allowedUploadHosts?: string[];
}) {
    const now = dependencies.now ?? (() => new Date());
    const maximumFileBytes = dependencies.maximumFileBytes ?? 25 * 1024 * 1024;
    const facilityQuotaBytes = dependencies.facilityQuotaBytes ?? 250 * 1024 * 1024;
    const allowedUploadHosts = new Set((dependencies.allowedUploadHosts ?? [])
        .map((hostname) => hostname.trim().toLowerCase().replace(/\.$/, ''))
        .filter((hostname) => hostname.length > 0 && net.isIP(hostname) === 0 && hostname !== 'localhost' && !hostname.endsWith('.localhost')));

    function requireProvider(): MobileMultipartProvider {
        if (!dependencies.provider || allowedUploadHosts.size === 0) {
            throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE', 'Private multipart upload provider is unavailable or not allowlisted');
        }
        return dependencies.provider;
    }

    async function cleanupStoredRow(
        db: any,
        row: any,
        leaseToken?: string,
        transientUploadId?: string,
    ): Promise<boolean> {
        const provider = requireProvider();
        const action = row.cleanupAction as MobileAttachmentCleanupAction | undefined;
        if (action !== 'ABORT' && action !== 'DELETE') return false;
        let effectiveAction = action;
        const attemptedAt = now();
        const fencedWhere = {
            id: row.id,
            ...(row.companyId ? { companyId: row.companyId } : {}),
            storageDeletedAt: null,
            ...(leaseToken ? {
                cleanupLeaseToken: leaseToken,
                cleanupLeaseExpiresAt: { gt: attemptedAt },
            } : {}),
        };
        try {
            let status: MobileAttachmentProviderReconciliation;
            if (action === 'ABORT') {
                const uploadId = row.providerUploadIdCiphertext
                    ? decryptUploadId(dependencies.secret, row.id, row.providerUploadIdCiphertext)
                    : transientUploadId;
                status = await provider.abort({
                    attachmentId: row.id,
                    allocationId: row.clientAllocationId,
                    objectKey: row.objectKey,
                    ...(uploadId ? { uploadId } : {}),
                });
            } else {
                status = await provider.delete({ attachmentId: row.id, allocationId: row.clientAllocationId, objectKey: row.objectKey });
            }
            if (status !== 'ABSENT') {
                status = await provider.reconcile({ attachmentId: row.id, allocationId: row.clientAllocationId, objectKey: row.objectKey });
            }
            if (action === 'ABORT' && status === 'OBJECT') {
                const promoted = await db.mobileAttachmentUpload.updateMany({
                    where: fencedWhere,
                    data: {
                        state: 'REJECTED',
                        providerLifecycle: 'OBJECT',
                        cleanupAction: 'DELETE',
                        cleanupReason: 'PROVIDER_RECONCILED_FINALIZED_OBJECT',
                        finalizedObjectAt: row.finalizedObjectAt ?? attemptedAt,
                        cleanupAvailableAt: attemptedAt,
                    },
                });
                if (promoted.count !== 1) return false;
                effectiveAction = 'DELETE';
                status = await provider.delete({ attachmentId: row.id, allocationId: row.clientAllocationId, objectKey: row.objectKey });
                if (status !== 'ABSENT') {
                    status = await provider.reconcile({ attachmentId: row.id, allocationId: row.clientAllocationId, objectKey: row.objectKey });
                }
            }
            if (status !== 'ABSENT') throw new Error('provider did not prove object absence');
            const released = await db.mobileAttachmentUpload.updateMany({
                where: fencedWhere,
                data: {
                    state: 'REJECTED',
                    providerLifecycle: 'ABSENT',
                    cleanupAttemptedAt: attemptedAt,
                    providerAbsentConfirmedAt: attemptedAt,
                    storageDeletedAt: attemptedAt,
                    cleanupAvailableAt: null,
                },
            });
            return released.count === 1;
        } catch {
            const retryAt = new Date(attemptedAt.getTime() + Math.min(60 * 60_000, 1_000 * (2 ** Math.min(10, Number(row.cleanupAttemptCount ?? 0)))));
            try {
                const scheduled = await db.mobileAttachmentUpload.updateMany({
                    where: fencedWhere,
                    data: {
                        state: 'REJECTED',
                        cleanupAction: effectiveAction,
                        cleanupReason: effectiveAction === 'ABORT' ? 'MULTIPART_ABORT_RETRY' : 'FINALIZED_OBJECT_DELETE_RETRY',
                        cleanupAttemptedAt: attemptedAt,
                        cleanupAttemptCount: { increment: 1 },
                        cleanupAvailableAt: retryAt,
                        ...(leaseToken ? { cleanupLeaseToken: leaseToken, cleanupLeaseExpiresAt: retryAt } : {}),
                    },
                });
                if (scheduled.count !== 1) return false;
            } catch {
                // The durable allocation remains quota-counted for the next tenant sweep.
            }
            return false;
        }
    }

    async function cleanupExpired(companyId: string, limit = 100) {
        requireProvider();
        const db = dependencies.tenantDb(companyId);
        const maximum = Math.max(1, Math.min(500, limit));
        const pageSize = Math.min(100, maximum);
        let cursor: string | undefined;
        let discovered = 0;
        let cleaned = 0;
        while (discovered < maximum) {
            const currentTime = now();
            const rows = await db.mobileAttachmentUpload.findMany({
                where: {
                    companyId,
                    storageDeletedAt: null,
                    AND: [
                        { OR: [{ cleanupAvailableAt: null }, { cleanupAvailableAt: { lte: currentTime } }] },
                        { OR: [{ cleanupLeaseExpiresAt: null }, { cleanupLeaseExpiresAt: { lte: currentTime } }] },
                        { OR: [
                            { cleanupAction: 'ABORT', state: { in: ['STAGED', 'UPLOADING'] }, uploadExpiresAt: { lte: currentTime } },
                            { cleanupAction: 'ABORT', state: 'REJECTED' },
                            { cleanupAction: 'DELETE', state: { in: ['UPLOADED', 'REJECTED'] } },
                        ] },
                    ],
                },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: Math.min(pageSize, maximum - discovered),
                ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            });
            if (rows.length === 0) break;
            for (const row of rows) {
                cursor = row.id;
                discovered += 1;
                const token = crypto.randomUUID();
                const leaseUntil = new Date(currentTime.getTime() + 60_000);
                const claimed = await db.mobileAttachmentUpload.updateMany({
                    where: {
                        id: row.id,
                        companyId,
                        cleanupAction: row.cleanupAction,
                        storageDeletedAt: null,
                        OR: [{ cleanupLeaseExpiresAt: null }, { cleanupLeaseExpiresAt: { lte: currentTime } }],
                    },
                    data: { cleanupLeaseToken: token, cleanupLeaseExpiresAt: leaseUntil },
                });
                if (claimed.count === 1 && await cleanupStoredRow(db, { ...row, cleanupLeaseToken: token }, token)) cleaned += 1;
            }
            if (rows.length < pageSize) break;
        }
        return { discovered, cleaned };
    }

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
        const provider = requireProvider();
        const db = dependencies.tenantDb(auth.user.companyId);
        await cleanupExpired(auth.user.companyId);
        const attachmentId = crypto.randomUUID();
        const allocationId = crypto.randomUUID();
        const objectKey = `mobile-private/${crypto.randomBytes(32).toString('hex')}`;
        const stagedExpiresAt = new Date(now().getTime() + ATTACHMENT_RECOVERY_GRACE_MS);
        const staged = await db.$transaction(async (tx: any) => {
            // Serializes the cross-facility per-principal/device reservation cap.
            if (typeof tx.$executeRaw === 'function') {
                await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${auth.user.companyId}:${auth.user.id}:${auth.device.id}`}, 0)) /* companyId principal device */`);
            }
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
            const activeReservations = await tx.mobileAttachmentUpload.count({
                where: {
                    companyId: auth.user.companyId, userId: auth.user.id, deviceId: auth.device.id,
                    storageDeletedAt: null, state: { in: ['STAGED', 'UPLOADING'] },
                },
            });
            if (activeReservations >= MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT) {
                throw new MobileApiError(429, 'MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT', 'Too many active attachment reservations for this device');
            }
            const quota = await tx.mobileAttachmentUpload.aggregate({
                where: { facilityId: request.facilityId, storageDeletedAt: null },
                _sum: { byteSize: true },
            });
            const used = BigInt(quota._sum.byteSize?.toString?.() ?? '0');
            if (used + BigInt(request.byteSize) > BigInt(facilityQuotaBytes)) {
                throw new MobileApiError(413, 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED', 'Facility attachment quota would be exceeded');
            }
            return tx.mobileAttachmentUpload.create({
                data: {
                    id: attachmentId, clientAllocationId: allocationId,
                    companyId: auth.user.companyId, facilityId: request.facilityId,
                    userId: auth.user.id, deviceId: auth.device.id,
                    entityType: request.entityType, entityId: request.entityId,
                    fileName: request.fileName, declaredMimeType: request.mimeType,
                    byteSize: BigInt(request.byteSize), declaredSha256: request.sha256,
                    objectKey,
                    uploadExpiresAt: stagedExpiresAt,
                    state: 'STAGED',
                    providerLifecycle: 'ALLOCATING',
                    cleanupAction: 'ABORT',
                    cleanupReason: 'ALLOCATION_INITIALIZATION_PENDING',
                },
            });
        });
        const initialized = await provider.initialize({
            attachmentId,
            allocationId,
            objectKey,
            mimeType: request.mimeType,
            byteSize: request.byteSize,
            partSize: 5 * 1024 * 1024,
        });
        const initializedExpiresAt = initialized.expiresAt instanceof Date && Number.isFinite(initialized.expiresAt.getTime())
            ? initialized.expiresAt
            : now();
        try {
            const persisted = await db.mobileAttachmentUpload.updateMany({
                where: { id: attachmentId, companyId: auth.user.companyId, state: 'STAGED', providerUploadIdCiphertext: null },
                data: {
                    providerUploadHash: uploadDigest(dependencies.secret, attachmentId, initialized.uploadId),
                    providerUploadIdCiphertext: encryptUploadId(dependencies.secret, attachmentId, initialized.uploadId),
                    uploadExpiresAt: initializedExpiresAt,
                    state: 'UPLOADING',
                    providerLifecycle: 'MULTIPART',
                    cleanupAction: 'ABORT',
                    cleanupReason: 'MULTIPART_UPLOAD_EXPIRES',
                },
            });
            if (persisted.count !== 1) throw new Error('attachment allocation persistence conflict');
        } catch (error) {
            await cleanupStoredRow(db, {
                ...staged,
                cleanupAction: 'ABORT',
                cleanupReason: 'PROVIDER_ID_PERSISTENCE_FAILED',
            }, undefined, initialized.uploadId);
            throw error;
        }
        const tracked = {
            ...staged,
            providerUploadHash: uploadDigest(dependencies.secret, attachmentId, initialized.uploadId),
            providerUploadIdCiphertext: encryptUploadId(dependencies.secret, attachmentId, initialized.uploadId),
            uploadExpiresAt: initializedExpiresAt,
            state: 'UPLOADING',
            providerLifecycle: 'MULTIPART',
            cleanupAction: 'ABORT',
            cleanupReason: 'MULTIPART_UPLOAD_EXPIRES',
        };
        let row: any;
        try {
            assertProviderIntent(initialized, auth, attachmentId, objectKey, request.mimeType, allowedUploadHosts, now());
            row = await db.$transaction(async (tx: any) => {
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
                const current = await tx.mobileAttachmentUpload.findFirst({
                    where: {
                        id: attachmentId,
                        userId: auth.user.id,
                        deviceId: auth.device.id,
                        facilityId: request.facilityId,
                        state: 'UPLOADING',
                        storageDeletedAt: null,
                    },
                });
                if (!assigned || !currentDevice || !current
                    || !mobileAllowedOperationTypes(auth.user.role, getFacilityCapabilities(auth.user as any, facility as any)).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                    throw new MobileApiError(403, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile attachment authorization changed before initialization completed');
                }
                await assertEntityScope(tx, auth, request.facilityId, request.entityType, request.entityId);
                const quota = await tx.mobileAttachmentUpload.aggregate({
                    where: { facilityId: request.facilityId, storageDeletedAt: null, id: { not: attachmentId } },
                    _sum: { byteSize: true },
                });
                const used = BigInt(quota._sum.byteSize?.toString?.() ?? '0');
                if (used + BigInt(request.byteSize) > BigInt(facilityQuotaBytes)) {
                    throw new MobileApiError(413, 'MOBILE_ATTACHMENT_QUOTA_EXCEEDED', 'Facility attachment quota would be exceeded');
                }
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
                return current;
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (error) {
            await cleanupStoredRow(db, tracked);
            throw error;
        }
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
        const provider = requireProvider();
        const request = parsed.data as MobileAttachmentCompleteRequest;
        const db = dependencies.tenantDb(auth.user.companyId);
        const staged = await db.mobileAttachmentUpload.findFirst({
            where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id, state: 'UPLOADING' },
        });
        if (!staged) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
        if (staged.uploadExpiresAt <= now()) {
            await cleanupStoredRow(db, staged);
            throw new MobileApiError(410, 'MOBILE_ATTACHMENT_UPLOAD_EXPIRED', 'Attachment upload expired and was aborted');
        }
        if (!safeEqual(staged.providerUploadHash, uploadDigest(dependencies.secret, attachmentId, request.uploadId))) {
            throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
        }
        let result: any;
        let providerCompleted = false;
        let providerCompletedAt: Date | null = null;
        try {
            const observed = await provider.complete({
                attachmentId,
                allocationId: staged.clientAllocationId,
                objectKey: staged.objectKey,
                uploadId: request.uploadId,
                parts: request.parts,
            });
            providerCompleted = true;
            const finalizedAt = now();
            providerCompletedAt = finalizedAt;
            const finalized = await db.mobileAttachmentUpload.updateMany({
                where: { id: staged.id, companyId: auth.user.companyId, state: 'UPLOADING', storageDeletedAt: null },
                data: {
                    state: 'UPLOADED',
                    providerLifecycle: 'OBJECT',
                    finalizedObjectAt: finalizedAt,
                    completedAt: finalizedAt,
                    cleanupAction: 'DELETE',
                    cleanupReason: 'FINALIZATION_PIPELINE_PENDING',
                    cleanupAvailableAt: new Date(finalizedAt.getTime() + ATTACHMENT_RECOVERY_GRACE_MS),
                },
            });
            if (finalized.count !== 1) throw new MobileApiError(409, 'MOBILE_ATTACHMENT_FINALIZATION_CONFLICT', 'Attachment finalization could not be recorded');
            const stagedMetadataValid = observed.byteSize === Number(staged.byteSize)
                && observed.sha256 === staged.declaredSha256
                && observed.detectedMimeType === staged.declaredMimeType
                && observed.magicBytesVerified === true;
            const scannerVerdict = stagedMetadataValid && dependencies.scanner
                ? await dependencies.scanner.scan({ attachmentId, objectKey: staged.objectKey, sha256: observed.sha256 })
                : null;
            result = await db.$transaction(async (tx: any) => {
                const current = await tx.mobileAttachmentUpload.findFirst({
                where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id, facilityId: staged.facilityId, state: 'UPLOADED' },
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
                    cleanupAction: state === 'REJECTED' ? 'DELETE' : null,
                    cleanupReason: state === 'REJECTED' ? 'COMPLETION_VALIDATION_REJECTED' : null,
                    cleanupAvailableAt: state === 'REJECTED' ? now() : null,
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
        } catch (error) {
            const failedAt = now();
            const cleanupAction: MobileAttachmentCleanupAction = providerCompleted ? 'DELETE' : 'ABORT';
            const failedRow = {
                ...staged,
                state: 'REJECTED',
                providerLifecycle: providerCompleted ? 'OBJECT' : staged.providerLifecycle,
                finalizedObjectAt: providerCompleted ? providerCompletedAt : staged.finalizedObjectAt,
                cleanupAction,
                cleanupReason: providerCompleted ? 'POST_FINALIZATION_PIPELINE_FAILED' : 'PRE_FINALIZATION_COMPLETION_FAILED',
                cleanupAttemptedAt: failedAt,
            };
            try {
                await db.mobileAttachmentUpload.updateMany({
                    where: { id: staged.id, storageDeletedAt: null },
                    data: {
                        state: 'REJECTED',
                        ...(providerCompleted ? {
                            providerLifecycle: 'OBJECT',
                            finalizedObjectAt: providerCompletedAt,
                            completedAt: providerCompletedAt,
                        } : {}),
                        quarantineReason: 'COMPLETION_PIPELINE_FAILED',
                        cleanupAction,
                        cleanupReason: failedRow.cleanupReason,
                        cleanupAttemptedAt: failedAt,
                        cleanupAvailableAt: failedAt,
                    },
                });
            } finally {
                await cleanupStoredRow(db, failedRow);
            }
            throw error;
        }
        if (result.state === 'REJECTED') await cleanupStoredRow(db, result);
        return {
            attachmentId: result.id,
            state: result.state,
            scannerStatus: result.scannerStatus,
            available: result.state === 'AVAILABLE',
        };
    }

    async function cancel(auth: MobileAuthContext, attachmentId: string) {
        requireProvider();
        const db = dependencies.tenantDb(auth.user.companyId);
        const row = await db.mobileAttachmentUpload.findFirst({
            where: {
                id: attachmentId,
                userId: auth.user.id,
                deviceId: auth.device.id,
                storageDeletedAt: null,
                state: { in: ['STAGED', 'UPLOADING', 'UPLOADED', 'PENDING_SCAN', 'AVAILABLE', 'QUARANTINED', 'REJECTED'] },
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
        const cleanupAction: MobileAttachmentCleanupAction = row.providerLifecycle === 'OBJECT' ? 'DELETE' : 'ABORT';
        const scheduled = await db.mobileAttachmentUpload.updateMany({
            where: { id: row.id, companyId: auth.user.companyId, storageDeletedAt: null },
            data: {
                state: 'REJECTED',
                cleanupAction,
                cleanupReason: 'USER_CANCELLED',
                cleanupAvailableAt: now(),
            },
        });
        if (scheduled.count !== 1) {
            throw new MobileApiError(409, 'MOBILE_ATTACHMENT_CLEANUP_CONFLICT', 'Attachment cleanup could not be scheduled');
        }
        if (!await cleanupStoredRow(db, { ...row, cleanupAction, cleanupReason: 'USER_CANCELLED' })) {
            throw new MobileApiError(503, 'MOBILE_ATTACHMENT_CLEANUP_FAILED', 'Attachment storage cleanup failed');
        }
        return { attachmentId, state: 'REJECTED', storageDeleted: true };
    }

    return { init, complete, cancel, cleanupExpired };
}

export const mobileAttachmentService = createMobileAttachmentService({
    tenantDb: getTenantPrisma,
    secret: config.jwtSecret || 'unconfigured-mobile-attachment-secret-do-not-use',
    allowedUploadHosts: (() => {
        try {
            return [
                ...config.mobileAttachmentUploadHosts,
                ...(config.s3.endpoint ? [new URL(config.s3.endpoint).hostname] : []),
            ];
        } catch {
            return config.mobileAttachmentUploadHosts;
        }
    })(),
});
