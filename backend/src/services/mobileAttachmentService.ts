import crypto from 'crypto';
import net from 'net';
import { LogAction, Prisma, UserRole, type MobileAttachmentUpload } from '@prisma/client';
import {
    canonicalMobileJson,
    MobileAttachmentCompleteRequestSchema,
    MobileAttachmentInitRequestSchema,
    type MobileAttachmentCompleteRequest,
    type MobileAttachmentInitRequest,
} from '@neryth/shared/mobile';
import { config } from '../config';
import { getTenantPrisma } from '../config/tenantPrisma';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import {
    assertMobileDomainMutationAllowed,
    type MobileAccountAuthorityTransactionDb,
} from './mobileAccountAuthorityService';
import { getFacilityCapabilities } from './capabilityService';
import { mobileAllowedOperationTypes } from './mobileAuthorizationService';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    assertCurrentMobileProtocol,
} from './mobileSyncProtocol';
import { createMobileAttachmentRuntime } from './mobileAttachmentRuntime';
import { MobileMultipartCompletionConflictError } from './mobileAttachmentProviderErrors';
import { lockAndCheckTenantStorageQuota } from './tenantQuotaService';
import type { StorageQuotaDb } from './tenantQuotaService';

type RequestContext = { ipAddress: string; requestId?: string };

export type MobileMultipartRange = {
    partNumber: number;
    byteStart: number;
    byteEndExclusive: number;
    byteLength: number;
};

export type MobileMultipartInitializationInput = {
    attachmentId: string;
    allocationId: string;
    objectKey: string;
    mimeType: string;
    byteSize: number;
    partSize: number;
    parts: readonly MobileMultipartRange[];
    signal: AbortSignal;
};

export type MobileMultipartInitialization = {
    uploadId: string;
    expiresAt: Date;
    parts: Array<{ partNumber: number; url: string; headers?: Record<string, string> }>;
};

export type MobileMultipartInitializationRecovery =
    | { status: 'FOUND'; initialization: MobileMultipartInitialization }
    | { status: 'ABSENT' }
    | { status: 'AMBIGUOUS' };

export type MobileMultipartProvider = {
    /**
     * Must authoritatively look up the stable allocationId before create.
     * ABSENT means it is safe to create; AMBIGUOUS must fail closed.
     */
    recoverInitialization(input: MobileMultipartInitializationInput): Promise<MobileMultipartInitializationRecovery>;
    initialize(input: MobileMultipartInitializationInput): Promise<MobileMultipartInitialization>;
    complete(input: {
        attachmentId: string;
        allocationId: string;
        objectKey: string;
        uploadId: string;
        parts: Array<{ partNumber: number; etag: string }>;
        signal?: AbortSignal;
    }): Promise<{
        byteSize: number;
        sha256: string;
        detectedMimeType: string;
        magicBytesVerified: boolean;
    }>;
    abort(input: { attachmentId: string; allocationId: string; objectKey: string; uploadId?: string; signal: AbortSignal }): Promise<MobileAttachmentProviderReconciliation>;
    delete(input: { attachmentId: string; allocationId: string; objectKey: string; signal: AbortSignal }): Promise<MobileAttachmentProviderReconciliation>;
    reconcile(input: { attachmentId: string; allocationId: string; objectKey: string; signal: AbortSignal }): Promise<MobileAttachmentProviderReconciliation>;
};

/** A commissioned provider must prove physical absence; no adapter is assumed. */
export type MobileAttachmentProviderReconciliation = 'ABSENT' | 'MULTIPART' | 'OBJECT';
export { MobileMultipartCompletionConflictError } from './mobileAttachmentProviderErrors';

/** Small per-principal/device cap across facilities; reservations remain quota-counted until absence is proven. */
export const MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT = 5;

export type MobileMalwareScanner = {
    scan(input: { attachmentId: string; objectKey: string; sha256: string; signal: AbortSignal }): Promise<'CLEAN' | 'MALICIOUS' | 'PENDING' | 'UNAVAILABLE'>;
};

type MobileAttachmentFacility = { id: string; sector: unknown; slaEnabled: boolean };

/** The tenant-scoped database surface used by mobile attachment workflows. */
export interface MobileAttachmentStore extends StorageQuotaDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    $executeRaw?(query: Prisma.Sql): Promise<number>;
    mobileAttachmentUpload: {
        findFirst(args: Prisma.MobileAttachmentUploadFindFirstArgs): Promise<MobileAttachmentUpload | null>;
        findMany(args: Prisma.MobileAttachmentUploadFindManyArgs): Promise<MobileAttachmentUpload[]>;
        count(args: Prisma.MobileAttachmentUploadCountArgs): Promise<number>;
        aggregate: StorageQuotaDb['mobileAttachmentUpload']['aggregate'];
        create(args: Prisma.MobileAttachmentUploadCreateArgs): Promise<MobileAttachmentUpload>;
        updateMany(args: Prisma.MobileAttachmentUploadUpdateManyArgs): Promise<{ count: number }>;
    };
    facility: {
        findFirst(args: Prisma.FacilityFindFirstArgs): Promise<MobileAttachmentFacility | null>;
    };
    facilityAssignment: {
        findFirst(args: Prisma.FacilityAssignmentFindFirstArgs): Promise<{ id: string } | null>;
    };
    workOrder: {
        findFirst(args: Prisma.WorkOrderFindFirstArgs): Promise<{ id: string } | null>;
    };
    part: {
        findFirst(args: Prisma.PartFindFirstArgs): Promise<{ id: string } | null>;
    };
    mobileDevice: {
        findFirst(args: Prisma.MobileDeviceFindFirstArgs): Promise<{ id: string } | null>;
    };
    activityLog: {
        create(args: Prisma.ActivityLogCreateArgs): Promise<unknown>;
    };
}

export interface MobileAttachmentDataClient extends MobileAttachmentStore {
    $transaction<T>(
        callback: (tx: MobileAttachmentStore) => Promise<T>,
        options?: { isolationLevel?: Prisma.TransactionIsolationLevel },
    ): Promise<T>;
}

const MOBILE_MULTIPART_PART_SIZE_BYTES = 5 * 1024 * 1024;
const MOBILE_MULTIPART_MAX_PARTS = 10_000;
type MobileEvidenceKindValue = 'PHOTO' | 'FILE' | 'SIGNATURE';
const V2_EVIDENCE_MIME_BY_KIND: Readonly<Record<MobileEvidenceKindValue, string>> = Object.freeze({
    PHOTO: 'image/jpeg',
    FILE: 'application/pdf',
    SIGNATURE: 'image/png',
});
const ATTACHMENT_RECOVERY_GRACE_MS = 15 * 60_000;
const ATTACHMENT_PROVIDER_LEASE_MS = 2 * 60_000;
const ATTACHMENT_PROVIDER_CALL_TIMEOUT_MS = 45_000;
const ATTACHMENT_PROVIDER_PIPELINE_TIMEOUT_MS = 90_000;
const ATTACHMENT_SCANNER_CALL_TIMEOUT_MS = 30_000;
type MobileAttachmentCleanupAction = 'ABORT' | 'DELETE';
type MobileAttachmentV2InitRequest = Omit<
    MobileAttachmentInitRequest,
    'protocolVersion' | 'clientEvidenceId' | 'idempotencyKey' | 'evidenceKind'
> & {
    protocolVersion: 2;
    clientEvidenceId: string;
    idempotencyKey: string;
    evidenceKind: NonNullable<MobileAttachmentInitRequest['evidenceKind']>;
};

function multipartRanges(byteSize: number, partSize = MOBILE_MULTIPART_PART_SIZE_BYTES): MobileMultipartRange[] {
    const count = Math.ceil(byteSize / partSize);
    if (!Number.isSafeInteger(byteSize) || byteSize < 1
        || !Number.isSafeInteger(partSize) || partSize < 1
        || count < 1 || count > MOBILE_MULTIPART_MAX_PARTS) {
        throw new MobileApiError(413, 'MOBILE_ATTACHMENT_TOO_LARGE', 'Attachment multipart manifest exceeds the server part limit');
    }
    return Array.from({ length: count }, (_, index) => {
        const byteStart = index * partSize;
        const byteEndExclusive = Math.min(byteSize, byteStart + partSize);
        return {
            partNumber: index + 1,
            byteStart,
            byteEndExclusive,
            byteLength: byteEndExclusive - byteStart,
        };
    });
}

function multipartManifestHash(byteSize: number, partSize: number, partCount: number): string {
    return crypto.createHash('sha256').update([
        'mobile-multipart-manifest-v2',
        String(byteSize),
        String(partSize),
        String(partCount),
    ].join('\u0000')).digest('hex');
}

class MobileAttachmentProviderTimeoutError extends Error {
    constructor() {
        super('Attachment provider operation timed out');
        this.name = 'MobileAttachmentProviderTimeoutError';
    }
}

class MobileAttachmentLeaseLostError extends Error {
    constructor() {
        super('Attachment provider lease was lost');
        this.name = 'MobileAttachmentLeaseLostError';
    }
}

function uploadDigest(secret: string, attachmentId: string, uploadId: string): string {
    return crypto.createHmac('sha256', secret).update(`${attachmentId}\u0000${uploadId}`).digest('hex');
}

function opaqueClientUploadToken(secret: string, attachmentId: string, allocationId: string): string {
    return crypto.createHmac('sha256', secret)
        .update(`mobile-client-upload-v2\u0000${attachmentId}\u0000${allocationId}`)
        .digest('base64url');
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
        // Pin the tag to 16 bytes: Node otherwise accepts truncated GCM tags.
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivEncoded, 'base64url'), { authTagLength: 16 });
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

function publicCompletionError(error: unknown): unknown {
    return error instanceof MobileMultipartCompletionConflictError
        ? new MobileApiError(409, 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH', 'Attachment completion did not match the durable range manifest')
        : error;
}

function isMobileAccountMutationRestriction(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('code' in error)) return false;
    return error.code === 'MOBILE_ACCOUNT_READ_ONLY' || error.code === 'MOBILE_ACCOUNT_ACCESS_RESTRICTED';
}

function attachmentInitRequestHash(
    request: MobileAttachmentV2InitRequest,
    companyId: string,
    deviceId: string,
): string {
    return crypto.createHash('sha256').update(canonicalMobileJson({
        protocolVersion: request.protocolVersion,
        schemaVersion: request.schemaVersion,
        companyId,
        deviceId,
        clientEvidenceId: request.clientEvidenceId,
        idempotencyKey: request.idempotencyKey,
        facilityId: request.facilityId,
        entityType: request.entityType,
        entityId: request.entityId,
        fileName: request.fileName,
        evidenceKind: request.evidenceKind,
        mimeType: request.mimeType,
        byteSize: request.byteSize,
        sha256: request.sha256,
    }), 'utf8').digest('hex');
}

async function assertEntityScope(
    db: MobileAttachmentStore,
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

function mobileAttachmentCapabilities(
    auth: MobileAuthContext,
    facility: { id: string; sector: unknown; slaEnabled: boolean },
) {
    return getFacilityCapabilities(
        auth.user as unknown as Parameters<typeof getFacilityCapabilities>[0],
        facility as unknown as Parameters<typeof getFacilityCapabilities>[1],
    );
}

function assertProviderIntent(
    initialized: Awaited<ReturnType<MobileMultipartProvider['initialize']>>,
    auth: MobileAuthContext,
    attachmentId: string,
    objectKey: string,
    mimeType: string,
    protocolVersion: number,
    byteSize: number,
    expectedParts: readonly MobileMultipartRange[],
    allowedUploadHosts: ReadonlySet<string>,
    currentTime: Date,
): void {
    const expiresAt = initialized.expiresAt instanceof Date ? initialized.expiresAt : new Date(NaN);
    const partNumbers = initialized.parts.map((part) => part.partNumber);
    const allowedHeaders = new Set(['content-type', 'content-range', 'content-md5', 'x-amz-checksum-sha256', 'x-amz-content-sha256']);
    const invalidHeaders = initialized.parts.some((part, index) => {
        const normalizedNames = new Set<string>();
        return Object.entries(part.headers ?? {}).some(([name, value]) => {
            const normalizedName = name.toLowerCase();
            const expectedPart = expectedParts[index];
            const invalidContentRange = normalizedName === 'content-range'
                && (protocolVersion !== 2
                    || !expectedPart
                    || value !== `bytes ${expectedPart.byteStart}-${expectedPart.byteEndExclusive - 1}/${byteSize}`);
            const invalid = !allowedHeaders.has(normalizedName)
                || normalizedNames.has(normalizedName)
                || (normalizedName === 'content-type' && value !== mimeType)
                || invalidContentRange
                || name.length > 256
                || value.length > 8_192
                || /[\r\n]/.test(name)
                || /[\r\n]/.test(value);
            normalizedNames.add(normalizedName);
            return invalid;
        });
    });
    if (!initialized.uploadId || initialized.uploadId.length > 512
        || initialized.uploadId.includes(auth.user.companyId)
        || initialized.uploadId.includes(attachmentId)
        || !Number.isFinite(expiresAt.getTime())
        || expiresAt <= currentTime
        || expiresAt.getTime() - currentTime.getTime() > 24 * 60 * 60 * 1_000
        || initialized.parts.length < 1 || initialized.parts.length > 10_000
        || initialized.parts.length !== expectedParts.length
        || new Set(partNumbers).size !== partNumbers.length
        || invalidHeaders
        || initialized.parts.some((part, index) => {
            const expectedPart = expectedParts[index];
            if (!expectedPart || expectedPart.partNumber !== part.partNumber) return true;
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
    tenantDb: (companyId: string) => MobileAttachmentDataClient;
    secret: string;
    provider?: MobileMultipartProvider;
    scanner?: MobileMalwareScanner;
    now?: () => Date;
    maximumFileBytes?: number;
    facilityQuotaBytes?: number;
    allowedUploadHosts?: string[];
    providerCallTimeoutMs?: number;
    providerPipelineTimeoutMs?: number;
    scannerCallTimeoutMs?: number;
    storageQuotaCheck?: typeof lockAndCheckTenantStorageQuota;
    mutationAuthorityCheck?: typeof assertMobileDomainMutationAllowed;
}) {
    const now = dependencies.now ?? (() => new Date());
    const maximumFileBytes = dependencies.maximumFileBytes ?? 25 * 1024 * 1024;
    const facilityQuotaBytes = dependencies.facilityQuotaBytes ?? 250 * 1024 * 1024;
    const providerCallTimeoutMs = Math.max(1, Math.min(
        ATTACHMENT_PROVIDER_CALL_TIMEOUT_MS,
        dependencies.providerCallTimeoutMs ?? ATTACHMENT_PROVIDER_CALL_TIMEOUT_MS,
    ));
    const providerPipelineTimeoutMs = Math.max(providerCallTimeoutMs, Math.min(
        ATTACHMENT_PROVIDER_LEASE_MS - 10_000,
        dependencies.providerPipelineTimeoutMs ?? ATTACHMENT_PROVIDER_PIPELINE_TIMEOUT_MS,
    ));
    const scannerCallTimeoutMs = Math.max(1, Math.min(
        ATTACHMENT_SCANNER_CALL_TIMEOUT_MS,
        dependencies.scannerCallTimeoutMs ?? ATTACHMENT_SCANNER_CALL_TIMEOUT_MS,
    ));
    const allowedUploadHosts = new Set((dependencies.allowedUploadHosts ?? [])
        .map((hostname) => hostname.trim().toLowerCase().replace(/\.$/, ''))
        .filter((hostname) => hostname.length > 0 && net.isIP(hostname) === 0 && hostname !== 'localhost' && !hostname.endsWith('.localhost')));
    const mutationAuthorityCheck = dependencies.mutationAuthorityCheck ?? assertMobileDomainMutationAllowed;

    async function assertLiveMutationAllowed(tx: MobileAttachmentStore, auth: MobileAuthContext): Promise<void> {
        await mutationAuthorityCheck(tx as MobileAccountAuthorityTransactionDb, {
            companyId: auth.user.companyId,
            principalId: auth.user.id,
        });
    }

    function hasUsableProvider(): boolean {
        return Boolean(dependencies.provider
            && typeof dependencies.provider.recoverInitialization === 'function'
            && typeof dependencies.provider.initialize === 'function'
            && allowedUploadHosts.size > 0);
    }

    function requireProvider(): MobileMultipartProvider {
        if (!hasUsableProvider()) {
            throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE', 'Private multipart upload provider is unavailable or not allowlisted');
        }
        return dependencies.provider!;
    }

    async function databaseNow(db: MobileAttachmentStore): Promise<Date> {
        const rows = await db.$queryRaw(Prisma.sql`SELECT clock_timestamp() AS "currentTime" /* companyId mobile attachment lease clock */`);
        const currentTime = Array.isArray(rows) ? rows[0]?.currentTime : undefined;
        if (currentTime instanceof Date && Number.isFinite(currentTime.getTime())) return currentTime;
        return now();
    }

    async function boundedExternalCall<T>(
        operation: (signal: AbortSignal) => Promise<T>,
        deadlineAt: number,
        perCallTimeoutMs: number,
        onLateResolution?: (value: T) => Promise<void>,
    ): Promise<T> {
        const remainingMs = Math.min(perCallTimeoutMs, deadlineAt - Date.now());
        if (remainingMs <= 0) throw new MobileAttachmentProviderTimeoutError();
        const controller = new AbortController();
        let timeout: NodeJS.Timeout | undefined;
        let timedOut = false;
        const operationPromise = operation(controller.signal);
        if (onLateResolution) {
            void operationPromise.then(async (value) => {
                if (timedOut) await onLateResolution(value);
            }, () => undefined).catch(() => undefined);
        }
        try {
            return await Promise.race([
                operationPromise,
                new Promise<never>((_resolve, reject) => {
                    timeout = setTimeout(() => {
                        timedOut = true;
                        controller.abort();
                        reject(new MobileAttachmentProviderTimeoutError());
                    }, remainingMs);
                    timeout.unref?.();
                }),
            ]);
        } finally {
            if (timeout) clearTimeout(timeout);
        }
    }

    async function boundedProviderCall<T>(
        operation: (signal: AbortSignal) => Promise<T>,
        deadlineAt = Date.now() + providerCallTimeoutMs,
        onLateResolution?: (value: T) => Promise<void>,
    ): Promise<T> {
        return boundedExternalCall(operation, deadlineAt, providerCallTimeoutMs, onLateResolution);
    }

    function cleanupEligibility(row: MobileAttachmentUpload, currentTime: Date) {
        return {
            id: row.id,
            companyId: row.companyId,
            cleanupAction: row.cleanupAction,
            state: row.state,
            storageDeletedAt: null,
            cleanupAvailableAt: row.cleanupAvailableAt
                ? { lte: currentTime }
                : null,
            ...(row.cleanupAction === 'ABORT' && (row.state === 'STAGED' || row.state === 'UPLOADING')
                ? { multipartIntentExpiresAt: { lte: currentTime } }
                : {}),
            AND: [
                { OR: [{ cleanupLeaseExpiresAt: null }, { cleanupLeaseExpiresAt: { lte: currentTime } }] },
                { OR: [{ completionLeaseExpiresAt: null }, { completionLeaseExpiresAt: { lte: currentTime } }] },
                { initializationLeaseToken: null },
            ],
        };
    }

    async function claimCleanupLease(
        db: MobileAttachmentStore,
        row: MobileAttachmentUpload,
    ): Promise<{ row: MobileAttachmentUpload; token: string } | null> {
        const currentTime = await databaseNow(db);
        if (row.initializationLeaseToken) {
            if (row.initializationLeaseExpiresAt && row.initializationLeaseExpiresAt > currentTime) return null;
            const releasedInitialization = await db.mobileAttachmentUpload.updateMany({
                where: {
                    id: row.id,
                    companyId: row.companyId,
                    initializationLeaseToken: row.initializationLeaseToken,
                    initializationLeaseExpiresAt: row.initializationLeaseExpiresAt
                        ? { lte: currentTime }
                        : null,
                },
                data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
            });
            if (releasedInitialization.count !== 1) return null;
            row = { ...row, initializationLeaseToken: null, initializationLeaseExpiresAt: null };
        }
        const token = crypto.randomUUID();
        const leaseUntil = new Date(currentTime.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
        const claimed = await db.mobileAttachmentUpload.updateMany({
            where: cleanupEligibility(row, currentTime),
            data: {
                cleanupLeaseToken: token,
                cleanupLeaseExpiresAt: leaseUntil,
                completionLeaseToken: null,
                completionLeaseExpiresAt: null,
            },
        });
        return claimed.count === 1
            ? { row: { ...row, cleanupLeaseToken: token, cleanupLeaseExpiresAt: leaseUntil }, token }
            : null;
    }

    async function cleanupStoredRow(
        db: MobileAttachmentStore,
        row: MobileAttachmentUpload,
        leaseToken: string,
        transientUploadId?: string,
    ): Promise<boolean> {
        const provider = requireProvider();
        const action = row.cleanupAction as MobileAttachmentCleanupAction | undefined;
        if (action !== 'ABORT' && action !== 'DELETE') return false;
        let effectiveAction = action;
        const fencedWhere = (currentTime: Date) => ({
            id: row.id,
            companyId: row.companyId,
            storageDeletedAt: null,
            cleanupLeaseToken: leaseToken,
            cleanupLeaseExpiresAt: { gt: currentTime },
        });
        const providerDeadlineAt = Date.now() + providerPipelineTimeoutMs;
        const callWhileCleanupOwned = async <T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> => {
            const beforeCall = await databaseNow(db);
            const renewedBefore = await db.mobileAttachmentUpload.updateMany({
                where: fencedWhere(beforeCall),
                data: { cleanupLeaseExpiresAt: new Date(beforeCall.getTime() + ATTACHMENT_PROVIDER_LEASE_MS) },
            });
            if (renewedBefore.count !== 1) throw new MobileAttachmentLeaseLostError();
            const value = await boundedProviderCall(operation, providerDeadlineAt);
            const afterCall = await databaseNow(db);
            const renewedAfter = await db.mobileAttachmentUpload.updateMany({
                where: fencedWhere(afterCall),
                data: { cleanupLeaseExpiresAt: new Date(afterCall.getTime() + ATTACHMENT_PROVIDER_LEASE_MS) },
            });
            if (renewedAfter.count !== 1) throw new MobileAttachmentLeaseLostError();
            return value;
        };
        try {
            let status: MobileAttachmentProviderReconciliation;
            if (action === 'ABORT') {
                const uploadId = row.providerUploadIdCiphertext
                    ? decryptUploadId(dependencies.secret, row.id, row.providerUploadIdCiphertext)
                    : transientUploadId;
                status = await callWhileCleanupOwned((signal) => provider.abort({
                    attachmentId: row.id,
                    allocationId: row.clientAllocationId,
                    objectKey: row.objectKey,
                    ...(uploadId ? { uploadId } : {}),
                    signal,
                }));
            } else {
                status = await callWhileCleanupOwned((signal) => provider.delete({
                    attachmentId: row.id,
                    allocationId: row.clientAllocationId,
                    objectKey: row.objectKey,
                    signal,
                }));
            }
            if (status !== 'ABSENT') {
                status = await callWhileCleanupOwned((signal) => provider.reconcile({
                    attachmentId: row.id,
                    allocationId: row.clientAllocationId,
                    objectKey: row.objectKey,
                    signal,
                }));
            }
            if (action === 'ABORT' && status === 'OBJECT') {
                const promotionTime = await databaseNow(db);
                const promoted = await db.mobileAttachmentUpload.updateMany({
                    where: fencedWhere(promotionTime),
                    data: {
                        state: 'REJECTED',
                        providerLifecycle: 'OBJECT',
                        cleanupAction: 'DELETE',
                        cleanupReason: 'PROVIDER_RECONCILED_FINALIZED_OBJECT',
                        finalizedObjectAt: row.finalizedObjectAt ?? promotionTime,
                        cleanupAvailableAt: promotionTime,
                    },
                });
                if (promoted.count !== 1) return false;
                effectiveAction = 'DELETE';
                status = await callWhileCleanupOwned((signal) => provider.delete({
                    attachmentId: row.id,
                    allocationId: row.clientAllocationId,
                    objectKey: row.objectKey,
                    signal,
                }));
                if (status !== 'ABSENT') {
                    status = await callWhileCleanupOwned((signal) => provider.reconcile({
                        attachmentId: row.id,
                        allocationId: row.clientAllocationId,
                        objectKey: row.objectKey,
                        signal,
                    }));
                }
            }
            if (status !== 'ABSENT') throw new Error('provider did not prove object absence');
            const completedAt = await databaseNow(db);
            const released = await db.mobileAttachmentUpload.updateMany({
                where: fencedWhere(completedAt),
                data: {
                    state: 'REJECTED',
                    providerLifecycle: 'ABSENT',
                    cleanupAttemptedAt: completedAt,
                    providerAbsentConfirmedAt: completedAt,
                    storageDeletedAt: completedAt,
                    cleanupAvailableAt: null,
                },
            });
            return released.count === 1;
        } catch (error) {
            if (error instanceof MobileAttachmentLeaseLostError) return false;
            const failureTime = await databaseNow(db);
            const retryAt = new Date(failureTime.getTime() + Math.min(60 * 60_000, 1_000 * (2 ** Math.min(10, Number(row.cleanupAttemptCount ?? 0)))));
            try {
                const scheduled = await db.mobileAttachmentUpload.updateMany({
                    where: fencedWhere(failureTime),
                    data: {
                        state: 'REJECTED',
                        cleanupAction: effectiveAction,
                        cleanupReason: effectiveAction === 'ABORT' ? 'MULTIPART_ABORT_RETRY' : 'FINALIZED_OBJECT_DELETE_RETRY',
                        cleanupAttemptedAt: failureTime,
                        cleanupAttemptCount: { increment: 1 },
                        cleanupAvailableAt: retryAt,
                        cleanupLeaseToken: leaseToken,
                        cleanupLeaseExpiresAt: retryAt,
                    },
                });
                if (scheduled.count !== 1) return false;
            } catch {
                // The durable allocation remains quota-counted for the next tenant sweep.
            }
            return false;
        }
    }

    async function scheduleAndCleanup(
        db: MobileAttachmentStore,
        row: MobileAttachmentUpload,
        cleanupAction: MobileAttachmentCleanupAction,
        cleanupReason: string,
        transientUploadId?: string,
    ): Promise<boolean> {
        const scheduledAt = await databaseNow(db);
        const leaseToken = crypto.randomUUID();
        const leaseUntil = new Date(scheduledAt.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
        const scheduled = await db.mobileAttachmentUpload.updateMany({
            where: {
                id: row.id,
                companyId: row.companyId,
                state: row.state,
                cleanupAction: row.cleanupAction ?? null,
                storageDeletedAt: null,
                cleanupLeaseToken: row.cleanupLeaseToken ?? null,
                cleanupLeaseExpiresAt: row.cleanupLeaseExpiresAt ? { lte: scheduledAt } : null,
                completionLeaseToken: row.completionLeaseToken ?? null,
                completionLeaseExpiresAt: row.completionLeaseExpiresAt ? { lte: scheduledAt } : null,
            },
            data: {
                state: 'REJECTED',
                cleanupAction,
                cleanupReason,
                cleanupAvailableAt: scheduledAt,
                cleanupLeaseToken: leaseToken,
                cleanupLeaseExpiresAt: leaseUntil,
                completionLeaseToken: null,
                completionLeaseExpiresAt: null,
            },
        });
        if (scheduled.count !== 1) return false;
        const cleanupRow: MobileAttachmentUpload = {
            ...row,
            state: 'REJECTED',
            cleanupAction,
            cleanupReason,
            cleanupAvailableAt: scheduledAt,
            cleanupLeaseToken: leaseToken,
            cleanupLeaseExpiresAt: leaseUntil,
            completionLeaseToken: null,
            completionLeaseExpiresAt: null,
        };
        return cleanupStoredRow(db, cleanupRow, leaseToken, transientUploadId);
    }

    async function cleanupExpired(companyId: string, limit = 100, excludeAttachmentId?: string) {
        requireProvider();
        const db = dependencies.tenantDb(companyId);
        const maximum = Math.max(1, Math.min(500, limit));
        const pageSize = Math.min(100, maximum);
        let cursor: string | undefined;
        let discovered = 0;
        let cleaned = 0;
        while (discovered < maximum) {
            const currentTime = await databaseNow(db);
            const rows = await db.mobileAttachmentUpload.findMany({
                where: {
                    companyId,
                    ...(excludeAttachmentId ? { id: { not: excludeAttachmentId } } : {}),
                    storageDeletedAt: null,
                    AND: [
                        { OR: [{ cleanupAvailableAt: null }, { cleanupAvailableAt: { lte: currentTime } }] },
                        { OR: [{ cleanupLeaseExpiresAt: null }, { cleanupLeaseExpiresAt: { lte: currentTime } }] },
                        { OR: [{ completionLeaseExpiresAt: null }, { completionLeaseExpiresAt: { lte: currentTime } }] },
                        { OR: [
                            { cleanupAction: 'ABORT', state: { in: ['STAGED', 'UPLOADING'] }, multipartIntentExpiresAt: { lte: currentTime } },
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
                const claimed = await claimCleanupLease(db, row);
                if (claimed && await cleanupStoredRow(db, claimed.row, claimed.token)) cleaned += 1;
            }
            if (rows.length < pageSize) break;
        }
        return { discovered, cleaned };
    }

    function initDescriptor(auth: MobileAuthContext, row: MobileAttachmentUpload) {
        return {
            protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
            schemaVersion: MOBILE_SCHEMA_VERSION,
            attachmentId: row.id,
            companyId: auth.user.companyId,
            facilityId: row.facilityId,
            entityType: row.entityType,
            entityId: row.entityId,
            fileName: row.fileName,
            evidenceKind: row.evidenceKind,
            mimeType: row.declaredMimeType,
            byteSize: Number(row.byteSize),
            sha256: row.declaredSha256,
            state: row.state,
            createdAt: row.createdAt.toISOString(),
        };
    }

    function initStatus(auth: MobileAuthContext, row: MobileAttachmentUpload) {
        const terminal = !['STAGED', 'UPLOADING'].includes(row.state);
        return {
            descriptor: initDescriptor(auth, row),
            multipartIntent: null,
            initializationStatus: terminal ? 'TERMINAL' : 'PENDING',
            retryable: !terminal,
            ...(terminal ? {} : { retryAfterSeconds: 2 }),
        };
    }

    async function writeInitSecurityAudit(
        db: MobileAttachmentStore,
        auth: MobileAuthContext,
        context: RequestContext,
        attachmentId: string | undefined,
        facilityId: string,
        reasonCode: string,
    ): Promise<void> {
        await db.activityLog.create({
            data: {
                userId: auth.user.id,
                userNameSnapshot: auth.user.name,
                action: LogAction.REJECT,
                entityType: 'MobileAttachmentUpload',
                ...(attachmentId ? { entityId: attachmentId } : {}),
                description: 'MOBILE_ATTACHMENT_IDEMPOTENCY_REJECTED',
                eventCode: 'MOBILE_ATTACHMENT_IDEMPOTENCY_REJECTED',
                category: 'SECURITY',
                companyId: auth.user.companyId,
                facilityId,
                requestId: context.requestId,
                ipAddress: context.ipAddress,
                outcome: 'REJECTED',
                metadata: { reasonCode },
            },
        });
    }

    async function init(auth: MobileAuthContext, input: unknown, context: RequestContext) {
        if (input && typeof input === 'object' && !Array.isArray(input)) {
            const candidate = input as Record<string, unknown>;
            if (typeof candidate.protocolVersion === 'number'
                && Number.isInteger(candidate.protocolVersion)
                && candidate.protocolVersion !== MOBILE_CURRENT_PROTOCOL_VERSION) {
                assertCurrentMobileProtocol(
                    candidate.protocolVersion,
                    'MOBILE_ATTACHMENT_PROTOCOL_UPGRADE_REQUIRED',
                    `Attachment initialization requires mobile protocol version ${MOBILE_CURRENT_PROTOCOL_VERSION}`,
                );
            }
            if (typeof candidate.evidenceKind === 'string'
                && Object.prototype.hasOwnProperty.call(V2_EVIDENCE_MIME_BY_KIND, candidate.evidenceKind)
                && typeof candidate.mimeType === 'string'
                && V2_EVIDENCE_MIME_BY_KIND[candidate.evidenceKind as MobileEvidenceKindValue] !== candidate.mimeType) {
                throw new MobileApiError(415, 'MOBILE_ATTACHMENT_MIME_UNSUPPORTED', 'Attachment MIME type is not supported');
            }
        }
        const parsed = MobileAttachmentInitRequestSchema.safeParse(input);
        if (!parsed.success) throw new MobileApiError(400, 'MOBILE_ATTACHMENT_INVALID', 'Attachment initialization request is invalid');
        const parsedRequest = parsed.data as MobileAttachmentInitRequest;
        assertCurrentMobileProtocol(
            parsedRequest.protocolVersion,
            'MOBILE_ATTACHMENT_PROTOCOL_UPGRADE_REQUIRED',
            `Attachment initialization requires mobile protocol version ${MOBILE_CURRENT_PROTOCOL_VERSION}`,
        );
        const request = parsedRequest as MobileAttachmentV2InitRequest;
        if (request.schemaVersion !== MOBILE_SCHEMA_VERSION) {
            throw new MobileApiError(426, 'MOBILE_SCHEMA_UNSUPPORTED', 'Attachment upload schema is unsupported');
        }
        if (V2_EVIDENCE_MIME_BY_KIND[request.evidenceKind as MobileEvidenceKindValue] !== request.mimeType) {
            throw new MobileApiError(415, 'MOBILE_ATTACHMENT_MIME_UNSUPPORTED', 'Attachment MIME type is not supported');
        }
        if (request.byteSize > maximumFileBytes) {
            throw new MobileApiError(413, 'MOBILE_ATTACHMENT_TOO_LARGE', 'Attachment exceeds the per-file quota');
        }
        const requestedParts = multipartRanges(request.byteSize);
        const requestedManifestHash = multipartManifestHash(
            request.byteSize,
            MOBILE_MULTIPART_PART_SIZE_BYTES,
            requestedParts.length,
        );
        const db = dependencies.tenantDb(auth.user.companyId);
        const requestHash = attachmentInitRequestHash(request, auth.user.companyId, auth.device.id);

        const allocation = await db.$transaction(async (rawTx) => {
            const tx = rawTx;
            await assertLiveMutationAllowed(tx, auth);
            // One lock serializes both the evidence identity and the shared device cap.
            if (typeof tx.$executeRaw === 'function') {
                await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${auth.user.companyId}:${auth.device.id}:${request.clientEvidenceId}`}, 0)) /* companyId device client evidence */`);
                await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${auth.user.companyId}:${auth.user.id}:${auth.device.id}`}, 0)) /* companyId principal device */`);
                await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${auth.user.companyId}:${request.facilityId}:mobile-attachment-facility-quota`}, 0)) /* companyId facility attachment quota */`);
            }
            const existing = await tx.mobileAttachmentUpload.findFirst({
                where: {
                    companyId: auth.user.companyId,
                    deviceId: auth.device.id,
                    OR: [
                        { clientEvidenceId: request.clientEvidenceId },
                        { initIdempotencyKey: request.idempotencyKey },
                    ],
                },
            });
            if (existing) {
                const exact = existing.userId === auth.user.id
                    && existing.clientEvidenceId === request.clientEvidenceId
                    && existing.initIdempotencyKey === request.idempotencyKey
                    && existing.initRequestHash === requestHash;
                if (!exact) {
                    await writeInitSecurityAudit(tx, auth, context, existing.id, existing.facilityId, 'ATTACHMENT_INIT_IDENTITY_MISMATCH');
                    return { mismatch: true as const, row: existing, created: false };
                }
            }
            const facility = await tx.facility.findFirst({
                where: { id: request.facilityId, isActive: true, deletedAt: null },
                select: { id: true, sector: true, slaEnabled: true },
            });
            const assigned = facility && (auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
                || await tx.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId: request.facilityId }, select: { id: true } }));
            if (!assigned) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
            if (!facility || !mobileAllowedOperationTypes(
                auth.user.role,
                mobileAttachmentCapabilities(auth, facility),
            ).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                throw new MobileApiError(403, 'MOBILE_ATTACHMENT_FORBIDDEN', 'Current role or facility capability forbids attachment evidence');
            }
            await assertEntityScope(tx, auth, request.facilityId, request.entityType, request.entityId);
            if (existing) {
                return { mismatch: false as const, row: existing, created: false };
            }
            if (!hasUsableProvider()) {
                throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE', 'Private multipart upload provider is unavailable or not allowlisted');
            }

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
            const subscriptionQuota = await (
                dependencies.storageQuotaCheck ?? lockAndCheckTenantStorageQuota
            )(
                tx,
                auth.user.companyId,
                BigInt(request.byteSize),
            );
            if (!subscriptionQuota.allowed) {
                throw new MobileApiError(
                    413,
                    'MOBILE_ATTACHMENT_SUBSCRIPTION_STORAGE_LIMIT',
                    'Subscription storage allowance would be exceeded',
                );
            }
            const row = await tx.mobileAttachmentUpload.create({
                data: {
                    id: crypto.randomUUID(),
                    clientAllocationId: crypto.randomUUID(),
                    clientEvidenceId: request.clientEvidenceId,
                    initIdempotencyKey: request.idempotencyKey,
                    initRequestHash: requestHash,
                    companyId: auth.user.companyId,
                    facilityId: request.facilityId,
                    userId: auth.user.id,
                    deviceId: auth.device.id,
                    entityType: request.entityType,
                    entityId: request.entityId,
                    fileName: request.fileName,
                    evidenceKind: request.evidenceKind,
                    declaredMimeType: request.mimeType,
                    byteSize: BigInt(request.byteSize),
                    declaredSha256: request.sha256,
                    multipartPartSize: MOBILE_MULTIPART_PART_SIZE_BYTES,
                    multipartPartCount: requestedParts.length,
                    multipartManifestHash: requestedManifestHash,
                    objectKey: `mobile-private/${crypto.randomBytes(32).toString('hex')}`,
                    uploadExpiresAt: new Date(now().getTime() + ATTACHMENT_RECOVERY_GRACE_MS),
                    multipartIntentExpiresAt: new Date(now().getTime() + ATTACHMENT_RECOVERY_GRACE_MS),
                    state: 'STAGED',
                    providerLifecycle: 'ALLOCATING',
                    cleanupAction: 'ABORT',
                    cleanupReason: 'PROVIDER_ALLOCATION_RECOVERY',
                },
            });
            return { mismatch: false as const, row, created: true };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

        if (allocation.mismatch) {
            throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Attachment evidence identity was already used with different content');
        }
        if (hasUsableProvider()) await cleanupExpired(auth.user.companyId, 100, allocation.row.id);
        let row = allocation.row;
        if (!['STAGED', 'UPLOADING'].includes(row.state) || row.storageDeletedAt) {
            return initStatus(auth, row);
        }
        if (!hasUsableProvider()) return initStatus(auth, row);
        const provider = requireProvider();

        const initializationLeaseToken = crypto.randomUUID();
        const providerClaim = await db.$transaction(async (rawTx) => {
            const tx = rawTx;
            await assertLiveMutationAllowed(tx, auth);
            const claimTime = await databaseNow(tx);
            const initializationLeaseExpiresAt = new Date(claimTime.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
            const claimed = await tx.mobileAttachmentUpload.updateMany({
                where: {
                    id: row.id,
                    companyId: auth.user.companyId,
                    userId: auth.user.id,
                    deviceId: auth.device.id,
                    clientEvidenceId: request.clientEvidenceId,
                    initIdempotencyKey: request.idempotencyKey,
                    initRequestHash: requestHash,
                    state: row.state,
                    providerLifecycle: row.providerLifecycle,
                    storageDeletedAt: null,
                    cleanupLeaseToken: null,
                    completionLeaseToken: null,
                    AND: [{ OR: [
                        { initializationLeaseExpiresAt: null },
                        { initializationLeaseExpiresAt: { lte: claimTime } },
                    ] }],
                },
                data: { initializationLeaseToken, initializationLeaseExpiresAt },
            });
            return { claimed, initializationLeaseExpiresAt };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        const { claimed, initializationLeaseExpiresAt } = providerClaim;
        if (claimed.count !== 1) {
            const current = await db.mobileAttachmentUpload.findFirst({
                where: {
                    companyId: auth.user.companyId,
                    userId: auth.user.id,
                    deviceId: auth.device.id,
                    clientEvidenceId: request.clientEvidenceId,
                },
            });
            if (!current) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
            if (current.initIdempotencyKey !== request.idempotencyKey || current.initRequestHash !== requestHash) {
                await writeInitSecurityAudit(db, auth, context, current.id, request.facilityId, 'ATTACHMENT_INIT_REPLAY_MISMATCH');
                throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Attachment evidence identity was already used with different content');
            }
            return initStatus(auth, current);
        }
        row = { ...row, initializationLeaseToken, initializationLeaseExpiresAt };

        let settleLateInitialization!: () => void;
        const lateInitializationSettled = new Promise<void>((resolve) => { settleLateInitialization = resolve; });
        const cleanupLateInitialization = row.state === 'STAGED'
            ? async (late: Awaited<ReturnType<MobileMultipartProvider['initialize']>>): Promise<void> => {
                await lateInitializationSettled;
                const lateUploadId = typeof late.uploadId === 'string' && late.uploadId.length > 0 && late.uploadId.length <= 512
                    ? late.uploadId
                    : undefined;
                const lateUploadHash = lateUploadId ? uploadDigest(dependencies.secret, row.id, lateUploadId) : null;
                const lateUploadCiphertext = lateUploadId ? encryptUploadId(dependencies.secret, row.id, lateUploadId) : null;
                const current = await db.mobileAttachmentUpload.findFirst({
                    where: {
                        id: row.id,
                        companyId: auth.user.companyId,
                        clientAllocationId: row.clientAllocationId,
                        objectKey: row.objectKey,
                    },
                });
                if (!current || current.state !== 'REJECTED') return;
                if (current.providerLifecycle === 'ABSENT'
                    && current.storageDeletedAt && current.providerAbsentConfirmedAt) {
                    if (!lateUploadId || !lateUploadHash || !lateUploadCiphertext) return;
                    const reopened = await db.$transaction(async (rawTx) => {
                        const tx = rawTx;
                        const recoveryTime = await databaseNow(tx);
                        const latest = await tx.mobileAttachmentUpload.findFirst({
                            where: {
                                id: row.id,
                                companyId: auth.user.companyId,
                                userId: auth.user.id,
                                deviceId: auth.device.id,
                                clientAllocationId: row.clientAllocationId,
                                clientEvidenceId: request.clientEvidenceId,
                                initIdempotencyKey: request.idempotencyKey,
                                initRequestHash: requestHash,
                                objectKey: row.objectKey,
                                state: 'REJECTED',
                                providerLifecycle: 'ABSENT',
                                storageDeletedAt: { not: null },
                                providerAbsentConfirmedAt: { not: null },
                            },
                        });
                        if (!latest) return null;
                        const reuseLiveToken = latest.cleanupLeaseToken
                            && latest.cleanupLeaseExpiresAt
                            && latest.cleanupLeaseExpiresAt > recoveryTime;
                        const recoveryLeaseToken = reuseLiveToken ? latest.cleanupLeaseToken : crypto.randomUUID();
                        const recoveryLeaseExpiresAt = reuseLiveToken
                            ? latest.cleanupLeaseExpiresAt
                            : new Date(recoveryTime.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
                        const claimed = await tx.mobileAttachmentUpload.updateMany({
                            where: {
                                id: latest.id,
                                companyId: auth.user.companyId,
                                clientAllocationId: row.clientAllocationId,
                                clientEvidenceId: request.clientEvidenceId,
                                initIdempotencyKey: request.idempotencyKey,
                                initRequestHash: requestHash,
                                state: 'REJECTED',
                                providerLifecycle: 'ABSENT',
                                storageDeletedAt: latest.storageDeletedAt,
                                providerAbsentConfirmedAt: latest.providerAbsentConfirmedAt,
                                ...(reuseLiveToken
                                    ? {
                                        cleanupLeaseToken: latest.cleanupLeaseToken,
                                        cleanupLeaseExpiresAt: { gt: recoveryTime },
                                    }
                                    : {
                                        AND: [{ OR: [
                                            { cleanupLeaseExpiresAt: null },
                                            { cleanupLeaseExpiresAt: { lte: recoveryTime } },
                                        ] }],
                                    }),
                            },
                            data: {
                                cleanupLeaseToken: recoveryLeaseToken,
                                cleanupLeaseExpiresAt: recoveryLeaseExpiresAt,
                                cleanupAction: 'ABORT',
                                cleanupReason: 'LATE_INITIALIZATION_RECOVERY',
                                cleanupAvailableAt: recoveryTime,
                            },
                        });
                        if (claimed.count !== 1) return null;
                        const restored = await tx.mobileAttachmentUpload.updateMany({
                            where: {
                                id: latest.id,
                                companyId: auth.user.companyId,
                                userId: auth.user.id,
                                deviceId: auth.device.id,
                                clientAllocationId: row.clientAllocationId,
                                clientEvidenceId: request.clientEvidenceId,
                                initIdempotencyKey: request.idempotencyKey,
                                initRequestHash: requestHash,
                                objectKey: row.objectKey,
                                state: 'REJECTED',
                                providerLifecycle: 'ABSENT',
                                storageDeletedAt: latest.storageDeletedAt,
                                providerAbsentConfirmedAt: latest.providerAbsentConfirmedAt,
                                cleanupLeaseToken: recoveryLeaseToken,
                                cleanupLeaseExpiresAt: { gt: recoveryTime },
                            },
                            data: {
                                providerLifecycle: 'MULTIPART',
                                providerUploadHash: lateUploadHash,
                                providerUploadIdCiphertext: lateUploadCiphertext,
                                uploadExpiresAt: late.expiresAt,
                                providerAbsentConfirmedAt: null,
                                storageDeletedAt: null,
                            },
                        });
                        return restored.count === 1
                            ? {
                                ...latest,
                                providerLifecycle: 'MULTIPART',
                                providerUploadHash: lateUploadHash,
                                providerUploadIdCiphertext: lateUploadCiphertext,
                                uploadExpiresAt: late.expiresAt,
                                providerAbsentConfirmedAt: null,
                                storageDeletedAt: null,
                                cleanupLeaseToken: recoveryLeaseToken,
                                cleanupLeaseExpiresAt: recoveryLeaseExpiresAt,
                                cleanupAction: 'ABORT',
                                cleanupReason: 'LATE_INITIALIZATION_RECOVERY',
                                cleanupAvailableAt: recoveryTime,
                            }
                            : null;
                    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
                    if (reopened?.cleanupLeaseToken) {
                        await cleanupStoredRow(db, reopened, reopened.cleanupLeaseToken, lateUploadId);
                    }
                    return;
                }
                if (current.storageDeletedAt || current.providerLifecycle === 'ABSENT') return;
                const cleanupClaimTime = await databaseNow(db);
                if ((current.cleanupLeaseExpiresAt && current.cleanupLeaseExpiresAt > cleanupClaimTime)
                    || (current.completionLeaseExpiresAt && current.completionLeaseExpiresAt > cleanupClaimTime)
                    || (current.cleanupAvailableAt && current.cleanupAvailableAt > cleanupClaimTime)) return;
                const cleanupClaim = await claimCleanupLease(db, current);
                if (!cleanupClaim) return;
                const recoveryTime = await databaseNow(db);
                const lateExpiresAt = late.expiresAt instanceof Date && Number.isFinite(late.expiresAt.getTime())
                    ? late.expiresAt
                    : new Date(recoveryTime.getTime() + ATTACHMENT_RECOVERY_GRACE_MS);
                const recoveredLifecycle = current.providerLifecycle === 'OBJECT'
                    ? 'OBJECT'
                    : lateUploadId ? 'MULTIPART' : current.providerLifecycle;
                const recoveredCleanupAction: MobileAttachmentCleanupAction = recoveredLifecycle === 'OBJECT' ? 'DELETE' : 'ABORT';
                const persisted = await db.mobileAttachmentUpload.updateMany({
                    where: {
                        id: row.id,
                        companyId: auth.user.companyId,
                        clientAllocationId: row.clientAllocationId,
                        objectKey: row.objectKey,
                        state: 'REJECTED',
                        storageDeletedAt: null,
                        cleanupLeaseToken: cleanupClaim.token,
                        cleanupLeaseExpiresAt: { gt: recoveryTime },
                    },
                    data: {
                        providerLifecycle: recoveredLifecycle,
                        providerUploadHash: lateUploadHash,
                        providerUploadIdCiphertext: lateUploadCiphertext,
                        uploadExpiresAt: lateExpiresAt,
                        cleanupAction: recoveredCleanupAction,
                        cleanupReason: 'LATE_INITIALIZATION_RECOVERY',
                        cleanupAvailableAt: recoveryTime,
                    },
                });
                if (persisted.count !== 1) return;
                await cleanupStoredRow(db, {
                    ...cleanupClaim.row,
                    providerLifecycle: recoveredLifecycle,
                    providerUploadHash: lateUploadHash,
                    providerUploadIdCiphertext: lateUploadCiphertext,
                    uploadExpiresAt: lateExpiresAt,
                    cleanupAction: recoveredCleanupAction,
                    cleanupReason: 'LATE_INITIALIZATION_RECOVERY',
                    cleanupAvailableAt: recoveryTime,
                }, cleanupClaim.token, lateUploadId);
            }
            : undefined;

        const initializationInput = (signal: AbortSignal): MobileMultipartInitializationInput => ({
            attachmentId: row.id,
            allocationId: row.clientAllocationId,
            objectKey: row.objectKey,
            mimeType: request.mimeType,
            byteSize: request.byteSize,
            partSize: row.multipartPartSize,
            parts: multipartRanges(Number(row.byteSize), row.multipartPartSize),
            signal,
        });

        let recovery: MobileMultipartInitializationRecovery;
        try {
            recovery = await boundedProviderCall(
                (signal) => provider.recoverInitialization(initializationInput(signal)),
                undefined,
                cleanupLateInitialization
                    ? async (lateRecovery) => {
                        if (lateRecovery?.status === 'FOUND') {
                            await cleanupLateInitialization(lateRecovery.initialization);
                        }
                    }
                    : undefined,
            );
        } catch {
            await db.mobileAttachmentUpload.updateMany({
                where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
            });
            settleLateInitialization();
            throw new MobileApiError(
                503,
                'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_UNAVAILABLE',
                'Private multipart allocation recovery is temporarily unavailable',
            );
        }
        if (!recovery || !['FOUND', 'ABSENT', 'AMBIGUOUS'].includes(recovery.status)
            || (recovery.status === 'FOUND' && !recovery.initialization)) {
            recovery = { status: 'AMBIGUOUS' };
        }
        if (recovery.status === 'AMBIGUOUS') {
            await db.mobileAttachmentUpload.updateMany({
                where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
            });
            settleLateInitialization();
            throw new MobileApiError(
                503,
                'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS',
                'Private multipart allocation recovery is ambiguous; retry later',
            );
        }
        if (recovery.status === 'ABSENT' && row.state !== 'STAGED') {
            await db.mobileAttachmentUpload.updateMany({
                where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
            });
            settleLateInitialization();
            throw new MobileApiError(
                503,
                'MOBILE_ATTACHMENT_PROVIDER_RECOVERY_AMBIGUOUS',
                'Private multipart allocation recovery conflicts with the durable upload state',
            );
        }

        let initialized: Awaited<ReturnType<MobileMultipartProvider['initialize']>>;
        if (recovery.status === 'FOUND') {
            initialized = recovery.initialization;
        } else {
            try {
                initialized = await boundedProviderCall(
                    (signal) => provider.initialize(initializationInput(signal)),
                    undefined,
                    cleanupLateInitialization,
                );
            } catch (error) {
                try {
                    await db.mobileAttachmentUpload.updateMany({
                        where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                        data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
                    });
                    if (row.state === 'STAGED') {
                        const current = await db.mobileAttachmentUpload.findFirst({ where: { id: row.id, userId: auth.user.id, deviceId: auth.device.id } });
                        if (current) await scheduleAndCleanup(db, current, 'ABORT', 'PROVIDER_INITIALIZATION_FAILED');
                    }
                } finally {
                    settleLateInitialization();
                }
                throw error;
            }
        }

        const uploadHash = uploadDigest(dependencies.secret, row.id, initialized.uploadId);
        const clientUploadToken = opaqueClientUploadToken(dependencies.secret, row.id, row.clientAllocationId);
        const clientUploadTokenHash = uploadDigest(dependencies.secret, row.id, clientUploadToken);
        if (row.state === 'UPLOADING') {
            if (!row.providerUploadHash || !safeEqual(row.providerUploadHash, uploadHash)
                || !row.clientUploadTokenHash || !safeEqual(row.clientUploadTokenHash, clientUploadTokenHash)) {
                await db.mobileAttachmentUpload.updateMany({
                    where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                    data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
                });
                await writeInitSecurityAudit(db, auth, context, row.id, request.facilityId, 'PROVIDER_ALLOCATION_IDEMPOTENCY_MISMATCH');
                throw new MobileApiError(503, 'MOBILE_ATTACHMENT_PROVIDER_INVALID', 'Private multipart provider did not preserve the durable allocation');
            }
        } else {
            try {
                await db.$transaction(async (rawTx) => {
                    const tx = rawTx;
                    await assertLiveMutationAllowed(tx, auth);
                    const allocationPersistTime = await databaseNow(tx);
                    const tokenPersisted = await tx.mobileAttachmentUpload.updateMany({
                        where: {
                            id: row.id,
                            companyId: auth.user.companyId,
                            state: 'STAGED',
                            providerLifecycle: 'ALLOCATING',
                            initializationLeaseToken,
                            initializationLeaseExpiresAt: { gt: allocationPersistTime },
                            AND: [{ OR: [
                                { clientUploadTokenHash: null },
                                { clientUploadTokenHash },
                            ] }],
                        },
                        data: { clientUploadTokenHash },
                    });
                    if (tokenPersisted.count !== 1) {
                        throw new MobileApiError(409, 'MOBILE_ATTACHMENT_INITIALIZATION_CONFLICT', 'Attachment initialization ownership was lost');
                    }
                    const persisted = await tx.mobileAttachmentUpload.updateMany({
                        where: {
                            id: row.id,
                            companyId: auth.user.companyId,
                            state: 'STAGED',
                            providerLifecycle: 'ALLOCATING',
                            providerUploadIdCiphertext: null,
                            initializationLeaseToken,
                            initializationLeaseExpiresAt: { gt: allocationPersistTime },
                        },
                        data: {
                            providerUploadHash: uploadHash,
                            providerUploadIdCiphertext: encryptUploadId(dependencies.secret, row.id, initialized.uploadId),
                            uploadExpiresAt: initialized.expiresAt,
                            state: 'UPLOADING',
                            providerLifecycle: 'MULTIPART',
                            cleanupAction: 'ABORT',
                            cleanupReason: 'PROVIDER_ALLOCATION_RECOVERY',
                        },
                    });
                    if (persisted.count !== 1) {
                        throw new MobileApiError(409, 'MOBILE_ATTACHMENT_INITIALIZATION_CONFLICT', 'Attachment initialization ownership was lost');
                    }
                }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
            } catch (error) {
                await db.mobileAttachmentUpload.updateMany({
                    where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                    data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
                });
                const current = await db.mobileAttachmentUpload.findFirst({ where: { id: row.id, userId: auth.user.id, deviceId: auth.device.id } });
                if (current) await scheduleAndCleanup(db, current, 'ABORT', 'PROVIDER_ID_PERSISTENCE_FAILED', initialized.uploadId);
                settleLateInitialization();
                throw error;
            }
            row = {
                ...row,
                clientUploadTokenHash,
                providerUploadHash: uploadHash,
                providerUploadIdCiphertext: encryptUploadId(dependencies.secret, row.id, initialized.uploadId),
                uploadExpiresAt: initialized.expiresAt,
                state: 'UPLOADING',
                providerLifecycle: 'MULTIPART',
            };
        }

        try {
            const durableParts = multipartRanges(Number(row.byteSize), row.multipartPartSize);
            if (row.multipartPartCount !== durableParts.length
                || !safeEqual(row.multipartManifestHash, multipartManifestHash(
                    Number(row.byteSize), row.multipartPartSize, row.multipartPartCount,
                ))) {
                throw new MobileApiError(503, 'MOBILE_ATTACHMENT_MANIFEST_INVALID', 'Durable multipart manifest is invalid');
            }
            assertProviderIntent(
                initialized,
                auth,
                row.id,
                row.objectKey,
                request.mimeType,
                request.protocolVersion,
                request.byteSize,
                durableParts,
                allowedUploadHosts,
                now(),
            );
        } catch (error) {
            await db.mobileAttachmentUpload.updateMany({
                where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
            });
            if (allocation.created) {
                const current = await db.mobileAttachmentUpload.findFirst({ where: { id: row.id, userId: auth.user.id, deviceId: auth.device.id } });
                if (current) await scheduleAndCleanup(db, current, 'ABORT', 'PROVIDER_INTENT_VALIDATION_FAILED', initialized.uploadId);
            }
            settleLateInitialization();
            throw error;
        }

        try {
            row = await db.$transaction(async (rawTx) => {
                const tx = rawTx;
                await assertLiveMutationAllowed(tx, auth);
                const transactionTime = await databaseNow(tx);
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
                        refreshExpiresAt: { gt: transactionTime },
                        authzFingerprint: auth.authzFingerprint,
                    },
                    select: { id: true },
                });
                const current = await tx.mobileAttachmentUpload.findFirst({
                    where: {
                        id: row.id,
                        userId: auth.user.id,
                        deviceId: auth.device.id,
                        facilityId: request.facilityId,
                        clientEvidenceId: request.clientEvidenceId,
                        initIdempotencyKey: request.idempotencyKey,
                        initRequestHash: requestHash,
                        state: 'UPLOADING',
                        storageDeletedAt: null,
                        initializationLeaseToken,
                        initializationLeaseExpiresAt: { gt: transactionTime },
                    },
                });
                if (!facility || !assigned || !currentDevice || !current
                    || !mobileAllowedOperationTypes(
                        auth.user.role,
                        mobileAttachmentCapabilities(auth, facility),
                    ).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                    throw new MobileApiError(403, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile attachment authorization changed before initialization completed');
                }
                await assertEntityScope(tx, auth, request.facilityId, request.entityType, request.entityId);
                if (allocation.created) {
                    await tx.activityLog.create({
                        data: {
                            userId: auth.user.id,
                            userNameSnapshot: auth.user.name,
                            action: LogAction.UPLOAD,
                            entityType: 'MobileAttachmentUpload',
                            entityId: row.id,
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
                }
                const refreshedIntent = await tx.mobileAttachmentUpload.updateMany({
                    where: {
                        id: row.id,
                        companyId: auth.user.companyId,
                        initializationLeaseToken,
                        initializationLeaseExpiresAt: { gt: transactionTime },
                    },
                    data: { multipartIntentExpiresAt: initialized.expiresAt },
                });
                if (refreshedIntent.count !== 1) throw new MobileApiError(409, 'MOBILE_ATTACHMENT_INITIALIZATION_CONFLICT', 'Attachment intent refresh ownership was lost');
                const released = await tx.mobileAttachmentUpload.updateMany({
                    where: {
                        id: row.id,
                        companyId: auth.user.companyId,
                        initializationLeaseToken,
                        initializationLeaseExpiresAt: { gt: transactionTime },
                        multipartIntentExpiresAt: initialized.expiresAt,
                    },
                    data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
                });
                if (released.count !== 1) throw new MobileApiError(409, 'MOBILE_ATTACHMENT_INITIALIZATION_CONFLICT', 'Attachment initialization ownership was lost');
                return {
                    ...current,
                    multipartIntentExpiresAt: initialized.expiresAt,
                    initializationLeaseToken: null,
                    initializationLeaseExpiresAt: null,
                };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (error) {
            await db.mobileAttachmentUpload.updateMany({
                where: { id: row.id, companyId: auth.user.companyId, initializationLeaseToken },
                data: { initializationLeaseToken: null, initializationLeaseExpiresAt: null },
            });
            if (allocation.created || isMobileAccountMutationRestriction(error)) {
                const current = await db.mobileAttachmentUpload.findFirst({ where: { id: row.id, userId: auth.user.id, deviceId: auth.device.id } });
                if (current) await scheduleAndCleanup(db, current, 'ABORT', 'POST_INITIALIZATION_AUTHORIZATION_FAILED');
            }
            settleLateInitialization();
            throw error;
        }
        settleLateInitialization();
        return {
            descriptor: initDescriptor(auth, row),
            multipartIntent: {
                uploadId: clientUploadToken,
                expiresAt: initialized.expiresAt.toISOString(),
                parts: initialized.parts.map(({ url, headers }, index) => ({
                    ...multipartRanges(Number(row.byteSize), row.multipartPartSize)[index],
                    url,
                    ...(headers ? { headers } : {}),
                })),
            },
            initializationStatus: 'READY',
            retryable: false,
        };
    }

    function completionRequestHash(request: MobileAttachmentCompleteRequest): string {
        return crypto.createHash('sha256').update(JSON.stringify({
            attachmentId: request.attachmentId,
            uploadId: request.uploadId,
            parts: request.parts.map((part: { partNumber: number; etag: string }) => ({
                partNumber: part.partNumber,
                etag: part.etag,
            })),
        })).digest('hex');
    }

    function completionResult(row: MobileAttachmentUpload) {
        return {
            attachmentId: row.id,
            state: row.state,
            scannerStatus: row.scannerStatus ?? 'UNAVAILABLE',
            available: row.state === 'AVAILABLE',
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
        const requestHash = completionRequestHash(request);
        const completionLeaseToken = crypto.randomUUID();
        const completionClaim = await db.$transaction(async (rawTx) => {
            const tx = rawTx;
            await assertLiveMutationAllowed(tx, auth);
            const staged = await tx.mobileAttachmentUpload.findFirst({
                where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id },
            });
            if (!staged) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
            const clientTokenHash = uploadDigest(dependencies.secret, attachmentId, request.uploadId);
            const expectedClientTokenHash = staged.clientUploadTokenHash ?? staged.providerUploadHash;
            if (!expectedClientTokenHash || !safeEqual(expectedClientTokenHash, clientTokenHash)) {
                throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
            }
            const durableParts = multipartRanges(Number(staged.byteSize), staged.multipartPartSize);
            const durableManifestValid = staged.multipartPartCount === durableParts.length
                && safeEqual(staged.multipartManifestHash, multipartManifestHash(
                    Number(staged.byteSize), staged.multipartPartSize, staged.multipartPartCount,
                ));
            const completionPartsMatch = request.parts.length === durableParts.length
                && request.parts.every((part, index) => part.partNumber === durableParts[index].partNumber);
            if (!durableManifestValid || !completionPartsMatch) {
                throw new MobileApiError(409, 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH', 'Attachment completion parts do not match the durable range manifest');
            }
            if (staged.completionRequestHash && staged.completionRequestHash !== requestHash) {
                throw new MobileApiError(409, 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH', 'Attachment completion payload does not match the durable attempt');
            }
            // Only the exact durable completion of an already verified object may retry an unavailable scanner.
            const rescan = staged.state === 'PENDING_SCAN'
                && staged.scannerStatus === 'UNAVAILABLE'
                && staged.quarantineReason === 'SCANNER_UNAVAILABLE'
                && staged.providerLifecycle === 'OBJECT'
                && staged.observedSha256 === staged.declaredSha256
                && staged.detectedMimeType === staged.declaredMimeType
                && staged.finalizedObjectAt !== null
                && staged.completedAt !== null
                && staged.completionRequestHash === requestHash
                && staged.storageDeletedAt === null
                && staged.cleanupAction === null
                && staged.cleanupReason === null
                && staged.cleanupAvailableAt === null
                && dependencies.scanner !== undefined;
            if (staged.state !== 'UPLOADING' && !rescan) return { staged, status: 'TERMINAL' as const };
            const claimTime = await databaseNow(tx);
            if (!rescan && staged.multipartIntentExpiresAt <= claimTime) return { staged, status: 'EXPIRED' as const };
            if (rescan) {
                const device = await tx.mobileDevice.findFirst({
                    where: {
                        id: auth.device.id, userId: auth.user.id, sessionId: auth.device.sessionId,
                        isActive: true, revokedAt: null, refreshExpiresAt: { gt: claimTime }, authzFingerprint: auth.authzFingerprint,
                    }, select: { id: true },
                });
                const facility = await tx.facility.findFirst({
                    where: { id: staged.facilityId, isActive: true, deletedAt: null }, select: { id: true, sector: true, slaEnabled: true },
                });
                const assigned = facility && (auth.user.role === UserRole.ADMIN || auth.user.role === UserRole.SUPER_ADMIN
                    || await tx.facilityAssignment.findFirst({ where: { userId: auth.user.id, facilityId: staged.facilityId }, select: { id: true } }));
                if (!device || !facility || !assigned || !mobileAllowedOperationTypes(auth.user.role, mobileAttachmentCapabilities(auth, facility)).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
                    throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
                }
                await assertEntityScope(tx, auth, staged.facilityId, staged.entityType, staged.entityId);
            }
            const completionLeaseExpiresAt = new Date(claimTime.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
            const claimed = await tx.mobileAttachmentUpload.updateMany({
                where: {
                    id: staged.id,
                    companyId: auth.user.companyId,
                    userId: auth.user.id,
                    deviceId: auth.device.id,
                    state: rescan ? 'PENDING_SCAN' : 'UPLOADING',
                    providerLifecycle: rescan ? 'OBJECT' : 'MULTIPART',
                    storageDeletedAt: null,
                    ...(rescan ? {
                        scannerStatus: 'UNAVAILABLE', quarantineReason: 'SCANNER_UNAVAILABLE',
                        observedSha256: staged.declaredSha256, detectedMimeType: staged.declaredMimeType,
                        finalizedObjectAt: { not: null }, completedAt: { not: null },
                        cleanupAction: null, cleanupReason: null, cleanupAvailableAt: null,
                    } : { multipartIntentExpiresAt: { gt: claimTime } }),
                    cleanupLeaseToken: null,
                    AND: [
                        { OR: [{ completionRequestHash: null }, { completionRequestHash: requestHash }] },
                        { OR: [{ completionLeaseExpiresAt: null }, { completionLeaseExpiresAt: { lte: claimTime } }] },
                    ],
                },
                data: {
                    completionLeaseToken,
                    completionLeaseExpiresAt,
                    completionRequestHash: requestHash,
                },
            });
            if (claimed.count !== 1) {
                const current = await tx.mobileAttachmentUpload.findFirst({
                    where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id },
                });
                if (!current) throw new MobileApiError(404, 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment upload not found');
                if (current.completionRequestHash && current.completionRequestHash !== requestHash) {
                    throw new MobileApiError(409, 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH', 'Attachment completion payload does not match the durable attempt');
                }
                return { staged: current, status: 'IN_PROGRESS' as const };
            }
            return { staged, status: 'CLAIMED' as const, rescan };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        const staged = completionClaim.staged;
        if (completionClaim.status === 'TERMINAL' || completionClaim.status === 'IN_PROGRESS') {
            return completionResult(staged);
        }
        if (completionClaim.status === 'EXPIRED') {
            await scheduleAndCleanup(db, staged, 'ABORT', 'UPLOAD_EXPIRED');
            throw new MobileApiError(410, 'MOBILE_ATTACHMENT_UPLOAD_EXPIRED', 'Attachment upload expired and was aborted');
        }
        const rescan = completionClaim.status === 'CLAIMED' && completionClaim.rescan;
        let result: MobileAttachmentUpload;
        let providerCompleted = false;
        let providerCompletedAt: Date | null = null;
        const renewCompletionOwnership = async (): Promise<Date | null> => {
            const currentTime = await databaseNow(db);
            const renewedUntil = new Date(currentTime.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
            const renewed = await db.mobileAttachmentUpload.updateMany({
                where: {
                    id: staged.id,
                    companyId: auth.user.companyId,
                    storageDeletedAt: null,
                    completionLeaseToken,
                    completionLeaseExpiresAt: { gt: currentTime },
                },
                data: { completionLeaseExpiresAt: renewedUntil },
            });
            return renewed.count === 1 ? currentTime : null;
        };
        try {
            if (!rescan && !staged.providerUploadIdCiphertext) {
                throw new MobileApiError(409, 'MOBILE_ATTACHMENT_COMPLETION_MISMATCH', 'Attachment upload metadata is incomplete');
            }
            // Rescanning reads the existing object through the scanner, which rechecks its actual SHA-256.
            // It never republishes bytes or relies on the prior unavailable verdict to authorize availability.
            const observed = rescan ? {
                byteSize: Number(staged.byteSize), sha256: staged.observedSha256 ?? '',
                detectedMimeType: staged.detectedMimeType ?? '', magicBytesVerified: true,
            } : await boundedProviderCall((signal) => provider.complete({
                attachmentId,
                allocationId: staged.clientAllocationId,
                objectKey: staged.objectKey,
                uploadId: decryptUploadId(dependencies.secret, attachmentId, staged.providerUploadIdCiphertext!),
                parts: request.parts,
                signal,
            }));
            providerCompleted = true;
            const finalizedAt = await db.$transaction(async (rawTx) => {
                const tx = rawTx;
                await assertLiveMutationAllowed(tx, auth);
                const transactionTime = await databaseNow(tx);
                const renewedUntil = new Date(transactionTime.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
                const renewed = await tx.mobileAttachmentUpload.updateMany({
                    where: {
                        id: staged.id,
                        companyId: auth.user.companyId,
                        state: rescan ? 'PENDING_SCAN' : 'UPLOADING',
                        storageDeletedAt: null,
                        cleanupLeaseToken: null,
                        completionLeaseToken,
                        completionLeaseExpiresAt: { gt: transactionTime },
                    },
                    data: { completionLeaseExpiresAt: renewedUntil },
                });
                if (renewed.count !== 1) return null;
                // A rescan owns an existing verified object. Keep its healthy pending state
                // so an interrupted scanner can be retried after lease expiry without scheduling deletion.
                if (rescan) return staged.finalizedObjectAt;
                const finalized = await tx.mobileAttachmentUpload.updateMany({
                    where: {
                        id: staged.id,
                        companyId: auth.user.companyId,
                        state: 'UPLOADING',
                        storageDeletedAt: null,
                        cleanupLeaseToken: null,
                        completionLeaseToken,
                        completionLeaseExpiresAt: { gt: transactionTime },
                    },
                    data: {
                        state: 'UPLOADED',
                        providerLifecycle: 'OBJECT',
                        finalizedObjectAt: transactionTime,
                        completedAt: transactionTime,
                        cleanupAction: 'DELETE',
                        cleanupReason: 'FINALIZATION_PIPELINE_PENDING',
                        cleanupAvailableAt: new Date(transactionTime.getTime() + ATTACHMENT_RECOVERY_GRACE_MS),
                    },
                });
                if (finalized.count !== 1) {
                    throw new MobileApiError(409, 'MOBILE_ATTACHMENT_FINALIZATION_CONFLICT', 'Attachment finalization could not be recorded');
                }
                return transactionTime;
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
            if (!finalizedAt) {
                const current = await db.mobileAttachmentUpload.findFirst({
                    where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id },
                });
                return completionResult(current ?? staged);
            }
            providerCompletedAt = finalizedAt;
            const stagedMetadataValid = observed.byteSize === Number(staged.byteSize)
                && observed.sha256 === staged.declaredSha256
                && observed.detectedMimeType === staged.declaredMimeType
                && observed.magicBytesVerified === true;
            let scannerVerdict: 'CLEAN' | 'MALICIOUS' | 'PENDING' | 'UNAVAILABLE' | null = null;
            if (stagedMetadataValid && dependencies.scanner) {
                if (!await renewCompletionOwnership()) {
                    const current = await db.mobileAttachmentUpload.findFirst({ where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id } });
                    return completionResult(current ?? staged);
                }
                try {
                    scannerVerdict = await boundedExternalCall(
                        (signal) => dependencies.scanner!.scan({
                            attachmentId,
                            objectKey: staged.objectKey,
                            sha256: observed.sha256,
                            signal,
                        }),
                        Date.now() + scannerCallTimeoutMs,
                        scannerCallTimeoutMs,
                    );
                } catch {
                    scannerVerdict = 'UNAVAILABLE';
                }
                if (!await renewCompletionOwnership()) {
                    const current = await db.mobileAttachmentUpload.findFirst({ where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id } });
                    return completionResult(current ?? staged);
                }
            }
            result = await db.$transaction(async (rawTx) => {
                const tx = rawTx;
                await assertLiveMutationAllowed(tx, auth);
                const transactionTime = await databaseNow(tx);
                const current = await tx.mobileAttachmentUpload.findFirst({
                    where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id, facilityId: staged.facilityId, state: rescan ? 'PENDING_SCAN' : 'UPLOADED' },
                });
                const device = await tx.mobileDevice.findFirst({
                    where: {
                        id: auth.device.id,
                        userId: auth.user.id,
                        sessionId: auth.device.sessionId,
                        isActive: true,
                        revokedAt: null,
                        refreshExpiresAt: { gt: transactionTime },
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
                if (!facility || !assigned
                    || !mobileAllowedOperationTypes(
                        auth.user.role,
                        mobileAttachmentCapabilities(auth, facility),
                    ).includes('EVIDENCE_DESCRIPTOR_APPEND')) {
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
                const updated = await tx.mobileAttachmentUpload.updateMany({
                    where: {
                        id: current.id,
                        state: rescan ? 'PENDING_SCAN' : 'UPLOADED',
                        completionLeaseToken,
                        completionLeaseExpiresAt: { gt: transactionTime },
                    },
                    data: {
                        detectedMimeType: observed.detectedMimeType,
                        observedSha256: observed.sha256,
                        state,
                        scannerStatus,
                        quarantineReason,
                        completedAt: transactionTime,
                        cleanupAction: state === 'REJECTED' ? 'DELETE' : null,
                        cleanupReason: state === 'REJECTED' ? 'COMPLETION_VALIDATION_REJECTED' : null,
                        cleanupAvailableAt: state === 'REJECTED' ? transactionTime : null,
                        completionLeaseToken: null,
                        completionLeaseExpiresAt: null,
                    },
                });
                if (updated.count !== 1) throw new MobileApiError(409, 'MOBILE_ATTACHMENT_FINALIZATION_CONFLICT', 'Attachment finalization lease was lost');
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
                return {
                    ...current,
                    detectedMimeType: observed.detectedMimeType,
                    observedSha256: observed.sha256,
                    state,
                    scannerStatus,
                    quarantineReason,
                    completedAt: transactionTime,
                    cleanupAction: state === 'REJECTED' ? 'DELETE' : null,
                    cleanupReason: state === 'REJECTED' ? 'COMPLETION_VALIDATION_REJECTED' : null,
                    cleanupAvailableAt: state === 'REJECTED' ? transactionTime : null,
                };
            });
        } catch (error) {
            const failureTime = await databaseNow(db);
            let current = await db.mobileAttachmentUpload.findFirst({
                where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id },
            });
            if (!current || current.completionLeaseToken !== completionLeaseToken
                || !current.completionLeaseExpiresAt || current.completionLeaseExpiresAt <= failureTime) {
                if (isMobileAccountMutationRestriction(error)) throw error;
                return completionResult(current ?? staged);
            }
            let reconciliation: MobileAttachmentProviderReconciliation | null = providerCompleted ? 'OBJECT' : null;
            if (!providerCompleted) {
                try {
                    if (!await renewCompletionOwnership()) return completionResult(current);
                    reconciliation = await boundedProviderCall((signal) => provider.reconcile({
                        attachmentId,
                        allocationId: staged.clientAllocationId,
                        objectKey: staged.objectKey,
                        signal,
                    }));
                    if (!await renewCompletionOwnership()) return completionResult(current);
                    current = await db.mobileAttachmentUpload.findFirst({
                        where: { id: attachmentId, userId: auth.user.id, deviceId: auth.device.id },
                    }) ?? current;
                } catch {
                    reconciliation = null;
                }
            }
            const mutationTime = await databaseNow(db);
            if (current.completionLeaseToken !== completionLeaseToken
                || !current.completionLeaseExpiresAt || current.completionLeaseExpiresAt <= mutationTime) {
                if (isMobileAccountMutationRestriction(error)) throw error;
                return completionResult(current);
            }
            if (!reconciliation) throw publicCompletionError(error);
            if (reconciliation === 'ABSENT') {
                await db.mobileAttachmentUpload.updateMany({
                    where: {
                        id: staged.id,
                        companyId: auth.user.companyId,
                        completionLeaseToken,
                        completionLeaseExpiresAt: { gt: mutationTime },
                    },
                    data: {
                        state: 'REJECTED',
                        providerLifecycle: 'ABSENT',
                        quarantineReason: 'COMPLETION_PIPELINE_FAILED',
                        cleanupAction: 'ABORT',
                        cleanupReason: 'PROVIDER_ABSENCE_CONFIRMED',
                        cleanupAttemptedAt: mutationTime,
                        providerAbsentConfirmedAt: mutationTime,
                        storageDeletedAt: mutationTime,
                        cleanupAvailableAt: null,
                        completionLeaseToken: null,
                        completionLeaseExpiresAt: null,
                    },
                });
                throw publicCompletionError(error);
            }
            const cleanupAction: MobileAttachmentCleanupAction = reconciliation === 'OBJECT' ? 'DELETE' : 'ABORT';
            const cleanupReason = reconciliation === 'OBJECT'
                ? 'POST_FINALIZATION_PIPELINE_FAILED'
                : 'PRE_FINALIZATION_COMPLETION_FAILED';
            const scheduled = await db.mobileAttachmentUpload.updateMany({
                where: {
                    id: staged.id,
                    companyId: auth.user.companyId,
                    storageDeletedAt: null,
                    completionLeaseToken,
                    completionLeaseExpiresAt: { gt: mutationTime },
                },
                data: {
                    state: 'REJECTED',
                    ...(reconciliation === 'OBJECT' ? {
                        providerLifecycle: 'OBJECT',
                        finalizedObjectAt: providerCompletedAt ?? mutationTime,
                        completedAt: providerCompletedAt ?? mutationTime,
                    } : {}),
                    quarantineReason: 'COMPLETION_PIPELINE_FAILED',
                    cleanupAction,
                    cleanupReason,
                    cleanupAvailableAt: mutationTime,
                    completionLeaseToken: null,
                    completionLeaseExpiresAt: null,
                },
            });
            if (scheduled.count === 1) {
                const failedRow: MobileAttachmentUpload = {
                    ...current,
                    state: 'REJECTED',
                    providerLifecycle: reconciliation === 'OBJECT' ? 'OBJECT' : current.providerLifecycle,
                    finalizedObjectAt: reconciliation === 'OBJECT' ? (providerCompletedAt ?? mutationTime) : current.finalizedObjectAt,
                    cleanupAction,
                    cleanupReason,
                    cleanupAvailableAt: mutationTime,
                };
                const cleanupClaim = await claimCleanupLease(db, failedRow);
                if (cleanupClaim) await cleanupStoredRow(db, cleanupClaim.row, cleanupClaim.token);
            }
            throw publicCompletionError(error);
        }
        if (result.state === 'REJECTED') {
            const cleanupClaim = await claimCleanupLease(db, result);
            if (cleanupClaim) await cleanupStoredRow(db, cleanupClaim.row, cleanupClaim.token);
        }
        return completionResult(result);
    }

    async function cancel(auth: MobileAuthContext, attachmentId: string) {
        requireProvider();
        const db = dependencies.tenantDb(auth.user.companyId);
        const scheduled = await db.$transaction(async (rawTx) => {
            const tx = rawTx;
            await assertLiveMutationAllowed(tx, auth);
            const row = await tx.mobileAttachmentUpload.findFirst({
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
            const scheduledAt = await databaseNow(tx);
            const leaseToken = crypto.randomUUID();
            const leaseUntil = new Date(scheduledAt.getTime() + ATTACHMENT_PROVIDER_LEASE_MS);
            const claimed = await tx.mobileAttachmentUpload.updateMany({
                where: {
                    id: row.id,
                    companyId: row.companyId,
                    state: row.state,
                    cleanupAction: row.cleanupAction ?? null,
                    storageDeletedAt: null,
                    cleanupLeaseToken: row.cleanupLeaseToken ?? null,
                    cleanupLeaseExpiresAt: row.cleanupLeaseExpiresAt ? { lte: scheduledAt } : null,
                    completionLeaseToken: row.completionLeaseToken ?? null,
                    completionLeaseExpiresAt: row.completionLeaseExpiresAt ? { lte: scheduledAt } : null,
                },
                data: {
                    state: 'REJECTED',
                    cleanupAction,
                    cleanupReason: 'USER_CANCELLED',
                    cleanupAvailableAt: scheduledAt,
                    cleanupLeaseToken: leaseToken,
                    cleanupLeaseExpiresAt: leaseUntil,
                    completionLeaseToken: null,
                    completionLeaseExpiresAt: null,
                },
            });
            return claimed.count === 1
                ? {
                    row: {
                        ...row,
                        state: 'REJECTED' as const,
                        cleanupAction,
                        cleanupReason: 'USER_CANCELLED',
                        cleanupAvailableAt: scheduledAt,
                        cleanupLeaseToken: leaseToken,
                        cleanupLeaseExpiresAt: leaseUntil,
                        completionLeaseToken: null,
                        completionLeaseExpiresAt: null,
                    },
                    leaseToken,
                }
                : null;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        if (!scheduled || !await cleanupStoredRow(db, scheduled.row, scheduled.leaseToken)) {
            throw new MobileApiError(503, 'MOBILE_ATTACHMENT_CLEANUP_FAILED', 'Attachment storage cleanup failed');
        }
        return { attachmentId, state: 'REJECTED', storageDeleted: true };
    }

    return {
        init,
        complete,
        cancel,
        cleanupExpired,
        isProviderAvailable: hasUsableProvider,
    };
}

const mobileAttachmentRuntime = createMobileAttachmentRuntime();

function mobileAttachmentStore(tx: unknown): MobileAttachmentStore {
    // The tenant Prisma transaction owns the full delegate surface. The mobile
    // workflow intentionally exposes a smaller structural contract, while the
    // injected commercial quota guard reuses company/document/photo delegates.
    return tx as MobileAttachmentStore;
}

function mobileAttachmentTenantDb(companyId: string): MobileAttachmentDataClient {
    const db = getTenantPrisma(companyId);
    return {
        $queryRaw: async (query) => db.$queryRaw(query),
        $executeRaw: async (query) => db.$executeRaw(query),
        company: {
            findUnique: async (args) => db.company.findUnique(args),
            findFirst: async (args) => db.company.findFirst(args),
        },
        document: { aggregate: async (args) => db.document.aggregate(args) },
        photo: {
            aggregate: async (args) => db.photo.aggregate(args),
            count: async (args) => db.photo.count(args),
        },
        storageDeletionOutbox: {
            aggregate: async (args) => db.storageDeletionOutbox.aggregate(args),
            count: async (args) => db.storageDeletionOutbox.count(args),
        },
        $transaction: async (callback, options) => db.$transaction(
            async (tx) => callback(mobileAttachmentStore(tx)),
            options,
        ),
        mobileAttachmentUpload: {
            findFirst: async (args) => db.mobileAttachmentUpload.findFirst(args),
            findMany: async (args) => db.mobileAttachmentUpload.findMany(args),
            count: async (args) => db.mobileAttachmentUpload.count(args),
            aggregate: async (args) => db.mobileAttachmentUpload.aggregate(args),
            create: async (args) => db.mobileAttachmentUpload.create(args),
            updateMany: async (args) => db.mobileAttachmentUpload.updateMany(args),
        },
        facility: { findFirst: async (args) => db.facility.findFirst(args) },
        facilityAssignment: { findFirst: async (args) => db.facilityAssignment.findFirst(args) },
        workOrder: { findFirst: async (args) => db.workOrder.findFirst(args) },
        part: { findFirst: async (args) => db.part.findFirst(args) },
        mobileDevice: { findFirst: async (args) => db.mobileDevice.findFirst(args) },
        activityLog: { create: async (args) => db.activityLog.create(args) },
    };
}

export const mobileAttachmentService = createMobileAttachmentService({
    tenantDb: mobileAttachmentTenantDb,
    secret: config.jwtSecret || 'unconfigured-mobile-attachment-secret-do-not-use',
    ...(mobileAttachmentRuntime ? {
        provider: mobileAttachmentRuntime.provider,
        scanner: mobileAttachmentRuntime.scanner,
    } : {}),
    // Uncommissioned storage remains fail-closed; normal LOCAL commissioning
    // uses private signed multipart storage and the real malware scanner.
    allowedUploadHosts: mobileAttachmentRuntime?.allowedUploadHosts ?? [],
});
